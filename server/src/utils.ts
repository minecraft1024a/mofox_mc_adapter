/**
 * Bridge 内部工具函数。
 *
 * 这些函数被多个 src/tools/* 下的 RPC 处理器共享，
 * 不属于任何单一工具，故单独抽出。函数均为纯函数，无副作用。
 */

/**
 * 归一化 Minecraft 资源名（item/block）。
 *
 * - 去掉 'minecraft:' 前缀（若有）
 * - 转小写
 *
 * 例：
 *   'minecraft:iron_ore' -> 'iron_ore'
 *   'Iron_Ore'           -> 'iron_ore'
 *   'iron_ore'           -> 'iron_ore'
 */
export function normalizeMcName(name: string): string {
  const trimmed = String(name ?? '').trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('minecraft:')) {
    return lower.slice('minecraft:'.length);
  }
  return lower;
}

/**
 * Vec3-like 坐标。
 * mineflayer 内部用 vec3 库，但工具处理器只需 {x,y,z} 即可。
 * 这里定义一个最小类型，便于和 bot.blockAt / bot.findBlocks 互操作。
 */
export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * 计算两点的欧氏距离。
 */
export function distance3d(a: Vec3Like, b: Vec3Like): number {
  return Math.sqrt(
    (a.x - b.x) ** 2 +
    (a.y - b.y) ** 2 +
    (a.z - b.z) ** 2,
  );
}

/**
 * 在 bot 可见实体中查找目标实体。
 *
 * 优先按 id 精确匹配（get_surroundings 返回的 id），否则按名称/类型模糊匹配：
 * - 名称匹配：实体 name / displayName / username 包含目标串（大小写不敏感）
 * - 类型匹配：实体 type 精确等于目标串（如 'minecraft:cow' / 'cow'）
 *
 * 若同时匹配到多个，返回距离 bot 最近的一个。找不到返回 null。
 *
 * @param b mineflayer Bot 实例
 * @param target 查找目标：实体 id（数字）或名称/类型（字符串）
 */
export function findEntity(
  b: { entities?: Record<number, { id: number; position?: Vec3Like; name?: string; displayName?: string; username?: string; type?: string; kind?: string }>; entity?: { position?: Vec3Like } | null },
  target: string | number,
): { id: number; position?: Vec3Like; name?: string; displayName?: string; username?: string; type?: string; kind?: string } | null {
  const entities = b.entities ?? {};
  const selfPos = b.entity?.position;

  if (typeof target === 'number') {
    const exact = entities[target];
    if (exact) return exact;
    // 数字也可能被当作字符串 id 传入
    for (const ent of Object.values(entities)) {
      if (String(ent.id) === String(target)) return ent;
    }
    return null;
  }

  const needle = normalizeMcName(target);
  if (!needle) return null;

  let best: ReturnType<typeof findEntity> = null;
  let bestDist = Infinity;
  for (const ent of Object.values(entities)) {
    const names = [
      ent.name,
      ent.displayName,
      ent.username,
      ent.type,
      ent.kind,
    ].filter((n): n is string => typeof n === 'string' && n.length > 0);
    let matched = false;
    for (const n of names) {
      const nNorm = normalizeMcName(n);
      if (nNorm === needle || nNorm.includes(needle) || needle.includes(nNorm)) {
        matched = true;
        break;
      }
    }
    if (!matched) continue;
    const dist = selfPos && ent.position ? distance3d(selfPos, ent.position) : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = ent;
    }
  }
  return best;
}

/**
 * 把坐标参数归一化为 {x,y,z} 数字。
 * 支持数字或数字字符串；非法时返回 null。
 */
export function parseCoords(
  args: Record<string, unknown>,
  ...keys: string[]
): { x: number; y: number; z: number } | null {
  const out: Record<string, number> = {};
  for (const key of keys) {
    const raw = args?.[key];
    const num = typeof raw === 'number' && Number.isFinite(raw)
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
    if (!Number.isFinite(num)) return null;
    out[key] = num;
  }
  return { x: out.x ?? 0, y: out.y ?? 0, z: out.z ?? 0 };
}

/**
 * 将 'top'/'bottom'/'north'/'south'/'east'/'west' 方向名映射为 Vec3Like。
 * 非法方向返回 null。
 */
export function parseFaceVector(face: string): Vec3Like | null {
  const f = String(face ?? '').trim().toLowerCase();
  switch (f) {
    case 'top': case 'up': return { x: 0, y: 1, z: 0 };
    case 'bottom': case 'down': return { x: 0, y: -1, z: 0 };
    case 'north': return { x: 0, y: 0, z: -1 };
    case 'south': return { x: 0, y: 0, z: 1 };
    case 'east': return { x: 1, y: 0, z: 0 };
    case 'west': return { x: -1, y: 0, z: 0 };
    default: return null;
  }
}

/**
 * 解析布尔参数（支持 true/false/1/0/'true'/'false'）。
 * 非法时返回默认值。
 */
export function parseBool(raw: unknown, def: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
  }
  return def;
}

/**
 * 自动装备挖掘该方块的最优工具（挖矿/石头等硬方块必需）。
 *
 * mineflayer 的 digTime 用 bot.heldItem（当前手持物品）计算挖掘速度：
 * 空手挖石头/矿石会按空手算（极慢甚至看起来"挖不下来"）。本函数在挖掘前
 * 用 pathfinder.bestHarvestTool 找到最优工具并装备到主手，大幅提升挖掘效率。
 *
 * @param b mineflayer Bot 实例（须已加载 pathfinder 插件）
 * @param block 目标方块（mineflayer Block 实例）
 * @returns 是否成功装备了工具（false = 无需工具或装备失败，空手继续）
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function autoEquipBestTool(b: any, block: any): Promise<boolean> {
  try {
    const pf = b.pathfinder;
    if (!pf || typeof pf.bestHarvestTool !== 'function') return false;
    const item = pf.bestHarvestTool(block);
    if (!item) return false;

    // 手里已经是该工具则跳过
    const held = b.heldItem;
    const heldName = held && typeof held.name === 'string' ? held.name : '';
    const itemName = (item as { name?: string })?.name ?? '';
    if (heldName === itemName || (itemName && heldName && itemName.includes(heldName))) {
      return true;
    }

    if (typeof b.equip === 'function') {
      await b.equip(item, 'hand');
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 将 bridge 出站数据编码为 JSON，64 位整数以十进制字符串传输。 */
export function stringifyBridgeJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? item.toString() : item,
  );
}
