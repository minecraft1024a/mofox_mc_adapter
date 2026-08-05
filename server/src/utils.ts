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

// ------------------------------------------------------------------
// 客户端 mod 列表扫描与声明
//
// mineflayer 无法实际加载 Java mod，但在登录握手阶段可以通过 custom payload
// 向服务端声明 mod 列表。对"不强制 mod 指纹校验"的服务器有效，能让 bot
// 通过 mod 白名单检查。严格校验的服务器仍会拒绝（需要完整 mod 二进制）。
//
// 用户提供一个 mods 目录，放 mod jar 文件，bot 启动时扫描并声明。
// ------------------------------------------------------------------

/** 单个 mod 描述（用于 Forge/Fabric 握手声明）。 */
export interface ModEntry {
  /** mod id（从文件名推断，如 'optifine'、'jei'） */
  modid: string;
  /** 版本（从文件名推断，可能为空字符串） */
  version: string;
  /** 原始文件名 */
  filename: string;
}

/**
 * 扫描 mods 目录，提取 .jar 文件列表。
 *
 * 文件名解析规则（常见 mod 命名）：
 *   'optifine-1.20.1.jar'        -> {modid:'optifine', version:'1.20.1'}
 *   'jei-1.20.1-15.2.0.27.jar'   -> {modid:'jei', version:'1.20.1-15.2.0.27'}
 *   'sodium-mc1.20.1-0.5.3.jar'  -> {modid:'sodium', version:'mc1.20.1-0.5.3'}
 *   'OptiFine_1.20.1.jar'        -> {modid:'optifine', version:'1.20.1'}
 *   'example.jar'                -> {modid:'example', version:''}
 *
 * Args:
 *   modsDir: mods 目录路径（绝对或相对）。不存在时返回空数组。
 *
 * Returns:
 *   ModEntry 数组（按 modid 字典序）。目录不存在或无 .jar 文件时返回空数组。
 */
export function scanMods(modsDir: string): ModEntry[] {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');

  let dir: string;
  try {
    dir = path.resolve(modsDir);
    const stat = fs.statSync(dir);
    if (!stat.isDirectory()) return [];
  } catch {
    // 目录不存在：返回空数组（用户尚未创建 mods 目录）
    return [];
  }

  const entries: ModEntry[] = [];
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  for (const file of files) {
    if (!file.toLowerCase().endsWith('.jar')) continue;
    // 去掉扩展名
    const base = file.slice(0, -4);
    // 分隔符：'-' 或 '_' 或 驼峰边界（OptiFine_xxx）
    // 取第一个分隔符前的部分作为 modid，其余作为 version
    let modid = base;
    let version = '';
    const m1 = base.match(/^([A-Za-z][A-Za-z0-9]*?)[-_](.+)$/);
    if (m1) {
      modid = m1[1].toLowerCase();
      version = m1[2];
    } else {
      // 无分隔符或分隔符后为空：整体作为 modid
      modid = base.toLowerCase();
    }
    // modid 规范化：去掉非字母数字字符（mod id 只允许 [a-z0-9_-]）
    modid = modid.replace(/[^a-z0-9_-]/g, '');
    if (!modid) modid = 'unknown';
    entries.push({ modid, version, filename: file });
  }
  entries.sort((a, b) => a.modid.localeCompare(b.modid));
  return entries;
}

/**
 * 构造 Forge mod 列表握手数据（FML|HS ModList payload 格式）。
 *
 * Forge 的 ModList payload 格式（简化版，仅含 modid@version）：
 *   { "modid@version": "present", ... }
 * 实际 FML 协议更复杂（含 SHA 哈希），这里只构造最小声明，
 * 对"检查 mod 是否存在但不校验哈希"的服务器有效。
 *
 * Args:
 *   mods: ModEntry 数组。
 *
 * Returns:
 *   Record<string, string> 形式的 mod 映射，key='modid@version'，value='present'。
 */
export function buildForgeModList(mods: ModEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  // Forge 自身总是存在于列表
  out['forge@'] = 'present';
  for (const m of mods) {
    out[`${m.modid}@${m.version}`] = 'present';
  }
  return out;
}

/**
 * 构造 Fabric mod 列表（fabric-networking-api-v1 声明格式）。
 *
 * Fabric 在 Login 阶段通过 'minecraft:brand' 与 'fabric:mod_list' 声明。
 * mod 列表格式：
 *   [ { id: 'fabric-api', version: '0.92.0' }, ... ]
 *
 * Args:
 *   mods: ModEntry 数组。
 *
 * Returns:
 *   对象数组，每项含 id 与 version。
 */
export function buildFabricModList(mods: ModEntry[]): Array<{ id: string; version: string }> {
  const out: Array<{ id: string; version: string }> = [
    // Fabric API 总是存在于列表
    { id: 'fabric-api', version: '0.0.0' },
    { id: 'fabricloader', version: '0.15.0' },
  ];
  for (const m of mods) {
    out.push({ id: m.modid, version: m.version });
  }
  return out;
}
