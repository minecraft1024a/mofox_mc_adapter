/**
 * get_surroundings 工具：查看 bot 周围方块与实体。
 *
 * 接口约定（与 Python 端 GetSurroundingsTool.execute 对齐）：
 *
 *   args = { radius?: number,        // 默认 8，上限 = bot 视距（chunk）× 16
 *            block_filter?: string,  // 可选，仅返回匹配方块（支持前缀/部分匹配）
 *            entity_filter?: string } // 'player'/'mob'/'item'/'all'，默认 'all'
 *
 *   result:
 *     { center: {x,y,z},
 *       radius: number,
 *       blocks: [{name, displayName, position:{x,y,z}, distance}],
 *       entities: [{id, uuid?, type, name, kind?, position, distance}] }
 *
 * 本处理器直接读取 mineflayer 的 findBlocks / entities / blockAt，
 * 不经过 MCBot 中间层（保持工具层自包含）。
 *
 * 注意：mineflayer 的 world.getBlock 内部会调用 pos.floored()，因此
 * 传给 blockAt 的坐标必须是真正的 Vec3 实例，不能用普通 {x,y,z} 对象。
 *
 * 半径上限与客户端视距同步：mineflayer 只能扫描已加载区块内的方块，
 * 上限取 bot.settings.viewDistance（区块数）× 16 格，超出也扫不到。
 */

import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { distance3d, normalizeMcName, type Vec3Like } from '../utils.js';

export const getSurroundingsHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('get_surroundings: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('get_surroundings: bot 实例不存在');
  const centerRaw = b.entity?.position as Vec3 | undefined;
  if (!centerRaw) throw new Error('get_surroundings: bot 位置未知');
  const center: Vec3Like = { x: centerRaw.x, y: centerRaw.y, z: centerRaw.z };

  // ---- 半径归一化：上限与服务器视距同步 ----
  // 优先用服务器下发的真实视距 bot.game.serverViewDistance（login 包，区块数），
  // 客户端请求值 bot.settings.viewDistance 只是 'far'|'normal'|'short'|'tiny'|number，
  // 实际下发的区块以服务器为准（服务器视距 = min(服务器配置, 客户端请求)）。
  // radius 超过已加载区块范围也扫不到方块，因此直接以上限截断。
  const viewDistanceChunks = viewDistanceToChunks(
    (b.game as { serverViewDistance?: unknown } | undefined)?.serverViewDistance ??
      (b.settings as { viewDistance?: unknown } | undefined)?.viewDistance,
  );
  const maxRadius = Math.max(1, viewDistanceChunks * 16);

  const radiusRaw = args?.radius;
  let radius = 8;
  if (typeof radiusRaw === 'number' && Number.isFinite(radiusRaw)) {
    radius = Math.floor(radiusRaw);
  } else if (typeof radiusRaw === 'string') {
    const parsed = Number(radiusRaw);
    if (Number.isFinite(parsed)) radius = Math.floor(parsed);
  }
  if (radius < 1) radius = 1;
  if (radius > maxRadius) radius = maxRadius;

  // ---- 实体类型过滤 ----
  const entityFilterRaw = String(args?.entity_filter ?? 'all').toLowerCase();
  const entityFilter: 'player' | 'mob' | 'item' | 'all' =
    entityFilterRaw === 'player' || entityFilterRaw === 'mob' ||
    entityFilterRaw === 'item' || entityFilterRaw === 'all'
      ? (entityFilterRaw as 'player' | 'mob' | 'item' | 'all')
      : 'all';

  const blockFilterRaw = args?.block_filter;
  const blockFilter: string | string[] =
    Array.isArray(blockFilterRaw)
      ? blockFilterRaw.map((f: unknown) => String(f).trim()).filter(Boolean)
      : typeof blockFilterRaw === 'string'
        ? blockFilterRaw.trim()
        : '';

  // ---- 实体查询 ----
  const entities = collectEntitiesNearby(b, entityFilter, radius, center, b.entity?.id);

  // ---- 方块查询 ----
  let blocks: {
    name: string;
    displayName: string;
    position: { x: number; y: number; z: number };
    distance: number;
  }[];

  const hasFilter = Array.isArray(blockFilter) ? blockFilter.length > 0 : blockFilter.length > 0;

  if (hasFilter) {
    blocks = findMatchingBlocks(b, blockFilter, radius, center);
  } else {
    blocks = collectNearbyBlockSummary(b, radius, center);
  }

  return {
    center: { x: center.x, y: center.y, z: center.z },
    radius,
    blocks,
    entities,
  };
};

/**
 * 在半径内查找匹配方块的列表（findBlocks）。
 *
 * blockFilter 支持：
 * - 完整 id：'minecraft:oak_log' / 'oak_log'
 * - 模糊后缀/前缀：'log' 会匹配所有以 'log' 结尾或包含 'log' 的方块
 *   （oak_log / birch_log / spruce_log 等），便于 LLM 用泛指名查询
 * - displayName 模糊匹配：'Oak Log' 也能命中
 * - 数组组合：['oak_log', 'birch_log'] 匹配任一（并集）
 *
 * 找不到任何匹配方块时返回空列表（不抛错），便于上层给出友好提示。
 */
function findMatchingBlocks(
  b: Bot,
  blockFilter: string | string[],
  radius: number,
  center: Vec3Like,
): {
  name: string;
  displayName: string;
  position: { x: number; y: number; z: number };
  distance: number;
}[] {
  const registry = (b as unknown as {
    registry?: {
      blocksByName?: Record<string, { id: number; name: string }>;
      blocksArray?: { id: number; name: string; displayName: string }[];
    };
  }).registry;
  if (!registry?.blocksByName) {
    return [];
  }

  // 解析匹配 id 列表（数组 = 各过滤条件的并集）
  const ids = resolveBlockIds(registry, blockFilter);
  if (ids.length === 0) {
    return [];
  }

  // findBlocks 的 matching 接受 number | number[]，传数组即"匹配任一 id"
  const positions = b.findBlocks({
    matching: ids,
    maxDistance: radius,
    count: 128,
    useExtraInfo: false,
  });

  return positions
    .map((p) => {
      const blk = b.blockAt(p as Vec3, false) as unknown as
        | { name?: string; displayName?: string }
        | null;
      const fallbackName = Array.isArray(blockFilter) ? blockFilter.join('/') : blockFilter;
      return {
        name: blk?.name ?? fallbackName,
        displayName: blk?.displayName ?? fallbackName,
        position: { x: p.x, y: p.y, z: p.z },
        distance: distance3d({ x: p.x, y: p.y, z: p.z }, center),
      };
    })
    .sort((a, b) => a.distance - b.distance);
}

/**
 * 把 blockFilter（字符串或字符串数组）解析为方块 id 列表。
 *
 * 解析顺序（对每个过滤项）：
 * 1. 精确匹配 blocksByName[normalized]
 * 2. 后缀/包含匹配：registry 中所有 name 以 blockFilter 结尾或包含 blockFilter 的方块
 * 3. displayName 精确匹配（大小写不敏感）
 * 4. displayName 包含匹配
 *
 * 找不到任何匹配返回空列表。
 */
function resolveBlockIds(
  registry: {
    blocksByName?: Record<string, { id: number; name: string }>;
    blocksArray?: { id: number; name: string; displayName: string }[];
  },
  blockFilter: string | string[],
): number[] {
  const out = new Set<number>();
  const filters = Array.isArray(blockFilter)
    ? blockFilter.map((f) => String(f).trim()).filter(Boolean)
    : [String(blockFilter).trim()];

  for (const item of filters) {
    if (!item) continue;
    const filter = normalizeMcName(item);
    const filterLower = item.toLowerCase();

    // 1. 精确 name 匹配
    const exact = registry.blocksByName?.[filter];
    if (exact) out.add(exact.id);

    const arr = registry.blocksArray ?? [];
    for (const blk of arr) {
      // 2. name 后缀/包含匹配（normalized 后比较）
      const n = normalizeMcName(blk.name);
      if (n === filter) {
        out.add(blk.id);
      } else if (filter.length >= 3 && (n.endsWith(filter) || n.includes(filter))) {
        out.add(blk.id);
      } else {
        // 3/4. displayName 匹配
        const dn = (blk.displayName ?? '').toLowerCase();
        if (dn === filterLower || (filter.length >= 3 && dn.includes(filterLower))) {
          out.add(blk.id);
        }
      }
    }
  }

  return Array.from(out);
}

/**
 * 不指定 block_filter 时收集附近方块的简化摘要。
 *
 * 手工遍历以 bot 为中心的小立方体，按距离收集最多 64 个非空气方块。
 *
 * 注意：blockAt 内部会调用 pos.floored()，因此必须传入真正的 Vec3 实例，
 * 不能用普通 {x,y,z} 对象。
 */
function collectNearbyBlockSummary(
  b: Bot,
  radius: number,
  center: Vec3Like,
): {
  name: string;
  displayName: string;
  position: { x: number; y: number; z: number };
  distance: number;
}[] {
  const cx = Math.floor(center.x);
  const cy = Math.floor(center.y);
  const cz = Math.floor(center.z);
  // 不指定过滤时限制扫描半径，避免立方体遍历过大
  const r = Math.min(radius, 16);
  const result: {
    name: string;
    displayName: string;
    position: { x: number; y: number; z: number };
    distance: number;
  }[] = [];

  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dz = -r; dz <= r; dz++) {
        const x = cx + dx;
        const y = cy + dy;
        const z = cz + dz;
        const blk = b.blockAt(new Vec3(x, y, z), false) as unknown as
          | { name?: string; displayName?: string }
          | null;
        if (!blk) continue;
        const name = blk.name;
        if (!name || name === 'air') continue;
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (distance > r) continue;
        result.push({
          name,
          displayName: blk.displayName ?? name,
          position: { x, y, z },
          distance,
        });
        if (result.length >= 64) {
          result.sort((a, b) => a.distance - b.distance);
          return result;
        }
      }
    }
  }
  result.sort((a, b) => a.distance - b.distance);
  return result;
}

/**
 * 收集 bot 周围实体（按类型过滤，按距离升序）。
 */
function collectEntitiesNearby(
  b: Bot,
  filter: 'player' | 'mob' | 'item' | 'all',
  radius: number,
  center: Vec3Like,
  selfId: number | undefined,
): {
  id: number;
  uuid?: string;
  type: string;
  name: string;
  kind?: string;
  position: { x: number; y: number; z: number };
  distance: number;
}[] {
  const out: {
    id: number;
    uuid?: string;
    type: string;
    name: string;
    kind?: string;
    position: { x: number; y: number; z: number };
    distance: number;
  }[] = [];

  const entities = (b as unknown as { entities?: Record<string, Entity> }).entities ?? {};
  for (const id of Object.keys(entities)) {
    const e = entities[id];
    if (!e || e.id === selfId) continue;
    const t = e.type;
    if (filter === 'player' && t !== 'player') continue;
    if (filter === 'mob' && t !== 'mob') continue;
    if (filter === 'item' && t !== 'orb' && t !== 'other') {
      const n = e.name ?? e.mobType ?? '';
      if (!/item/i.test(n) && t !== 'object') continue;
    }

    const pos = e.position as Vec3Like;
    const distance = distance3d(pos, center);
    if (radius > 0 && distance > radius) continue;

    out.push({
      id: e.id,
      uuid: e.uuid,
      type: t,
      name: e.name ?? e.mobType ?? e.username ?? e.displayName ?? '<unknown>',
      kind: e.kind,
      position: { x: pos.x, y: pos.y, z: pos.z },
      distance,
    });
  }

  out.sort((a, b) => a.distance - b.distance);
  return out;
}

/**
 * 把 mineflayer 的 ViewDistance（'far'|'normal'|'short'|'tiny'|number）
 * 归一化为区块数。
 *
 * 对应关系（mineflayer 约定）：
 * - 'far'    → 16
 * - 'normal' → 8（默认）
 * - 'short'  → 4
 * - 'tiny'   → 2
 * - number   → 原样（≥1）
 * - undefined/未知 → 8（保守默认）
 */
function viewDistanceToChunks(vd: unknown): number {
  if (typeof vd === 'number' && Number.isFinite(vd)) {
    return Math.max(1, Math.floor(vd));
  }
  switch (vd) {
    case 'far':
      return 16;
    case 'normal':
      return 8;
    case 'short':
      return 4;
    case 'tiny':
      return 2;
    default:
      return 8;
  }
}
