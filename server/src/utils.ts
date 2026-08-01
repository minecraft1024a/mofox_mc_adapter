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
