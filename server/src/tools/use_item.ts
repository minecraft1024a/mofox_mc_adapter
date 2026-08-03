/**
 * use_item 工具：使用（右键）手持物品。
 *
 * 接口约定（与 Python 端 UseItemTool.execute 对齐）：
 *
 *   args = { action?: 'use' | 'release' | 'stop' | 'status',  // 默认 'use'
 *            offhand?: boolean,                               // 是否用副手，默认 false
 *            hold_ms?: number }                               // use 蓄力后自动释放
 *
 *   result:
 *     { action, held: { name, displayName, count, slot } }
 *
 * 各 action 语义（对应玩家右键使用物品）：
 * - 'use'：bot.activateItem(offhand) —— 开始使用物品（吃食物/喝药水/拉弓/
 *   扔珍珠/放烟花/使用水桶等）。对需要持续持有的物品（弓/盾），这只是开始。
 * - 'release'：bot.deactivateItem() —— 发送释放使用物品包（射箭/长矛攻击等）。
 * - 'stop'：bot.deactivateItem() —— 立即取消使用（放下弓/盾等）。
 * - 'status'：查询当前手持物品信息（不执行任何动作）。
 *
 * 注意：
 * - 手持物品由 equip_item 工具决定；本工具只负责"用"的动作。
 * - 若手持为空（空气），'use' 等价于空手右键（一般无效果）。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseBool } from '../utils.js';

export const useItemHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('use_item: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('use_item: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'use').trim().toLowerCase();
  const action: 'use' | 'release' | 'stop' | 'status' =
    actionRaw === 'release' || actionRaw === 'stop' || actionRaw === 'status'
      ? actionRaw
      : 'use';

  const offhand = parseBool(args?.offhand, false);

  const held = b.heldItem;
  const heldInfo = held
    ? {
        name: held.name ?? '',
        displayName: held.displayName ?? '',
        count: held.count ?? 0,
        slot: held.slot ?? -1,
      }
    : null;

  if (action === 'use') {
    b.activateItem(offhand);
    const holdMs = clampInteger(args?.hold_ms, 0, 0, 60000);
    if (holdMs > 0) {
      await delay(holdMs);
      b.deactivateItem();
      return { action, held: heldInfo, hold_ms: holdMs, released: true };
    }
  } else if (action === 'release') {
    b.deactivateItem();
  } else if (action === 'stop') {
    b.deactivateItem();
  }

  return { action, held: heldInfo };
};

function clampInteger(raw: unknown, fallback: number, min: number, max: number): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
