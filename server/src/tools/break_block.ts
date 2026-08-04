/**
 * break_block 工具：让 bot 破坏指定坐标的方块。
 *
 * 接口约定（与 Python 端 BreakBlockTool.execute 对齐）：
 *
 *   args = { action: 'dig' | 'can_dig' | 'stop',
 *            x?: number, y?: number, z?: number,        // dig/can_dig 必需
 *            force_look?: 'true' | 'false' | 'ignore' } // dig 可选，默认 'true'
 *
 *   result:
 *     dig     -> {broken: true, position, name, displayName, dig_time_ms}
 *     can_dig -> {can_dig: bool, reason, name, displayName}
 *     stop    -> {stopped: true}
 *
 * 本处理器直接调用 mineflayer 的 bot.dig / canDigBlock / stopDigging。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import { autoEquipBestTool } from '../utils.js';
import type { RpcHandler } from './index.js';

const digQueues = new WeakMap<Bot, Promise<void>>();

export const breakBlockHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('break_block: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('break_block: bot 实例不存在');

  const action = String(args?.action ?? 'dig').toLowerCase();

  if (action === 'stop') {
    try { b.stopDigging(); } catch { /* ignore */ }
    return { stopped: true };
  }

  // action === 'dig' / 'can_dig'：解析坐标
  const x = Number(args?.x);
  const y = Number(args?.y);
  const z = Number(args?.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`break_block: 坐标 x/y/z 必须为有限数字，收到 x=${args?.x} y=${args?.y} z=${args?.z}`);
  }
  const block = b.blockAt(new Vec3(x, y, z), false);
  if (!block) {
    throw new Error(`break_block: 方块不在加载范围: (${x},${y},${z})`);
  }

  if (action === 'can_dig') {
    const ok = b.canDigBlock(block);
    return {
      can_dig: ok,
      reason: ok ? '' : '当前无法挖掘（可能需要合适工具或方块不可破坏）',
      name: (block as unknown as { name?: string }).name ?? '',
      displayName: (block as unknown as { displayName?: string }).displayName ?? '',
    };
  }

  if (action !== 'dig') {
    throw new Error(`break_block: 未知 action '${action}'，应为 'dig' / 'can_dig' / 'stop'`);
  }

  // action === 'dig'
  const flRaw = String(args?.force_look ?? 'true').toLowerCase();
  let forceLook: boolean | 'ignore';
  if (flRaw === 'true') forceLook = true;
  else if (flRaw === 'false') forceLook = false;
  else if (flRaw === 'ignore') forceLook = 'ignore';
  else throw new Error(`break_block: force_look 应为 'true'/'false'/'ignore'，收到 '${flRaw}'`);

  const previous = digQueues.get(b) ?? Promise.resolve();
  const queuedDig = previous.catch(() => undefined).then(async () => {
    // 挖掘前自动装备对该方块最优的工具（pathfinder.bestHarvestTool）。
    // 装备失败仅告警，不阻断挖掘（徒手也能挖，只是慢）。
    try {
      await autoEquipBestTool(b, block);
    } catch (e) {
      const err = e as Error;
      console.warn(`[break_block] 自动装备工具失败: ${err?.message || err}`);
    }
    const start = Date.now();
    await b.dig(block, forceLook, 'auto');
    const elapsed = Date.now() - start;

    return {
      broken: true,
      position: { x, y, z },
      name: (block as unknown as { name?: string }).name ?? '',
      displayName: (block as unknown as { displayName?: string }).displayName ?? '',
      dig_time_ms: elapsed,
    };
  });
  const queueTail = queuedDig.then(() => undefined, () => undefined);
  digQueues.set(b, queueTail);

  try {
    return await queuedDig;
  } finally {
    if (digQueues.get(b) === queueTail) digQueues.delete(b);
  }
};
