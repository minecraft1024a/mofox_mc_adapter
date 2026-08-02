/**
 * use_item 工具：使用（右键）手持物品。
 *
 * 接口约定（与 Python 端 UseItemTool.execute 对齐）：
 *
 *   args = { action?: 'use' | 'release' | 'stop' | 'status',  // 默认 'use'
 *            offhand?: boolean }                               // 是否用副手，默认 false
 *
 *   result:
 *     { action, held: { name, displayName, count, slot } }
 *
 * 各 action 语义（对应玩家右键使用物品）：
 * - 'use'：bot.activateItem(offhand) —— 开始使用物品（吃食物/喝药水/拉弓/
 *   扔珍珠/放烟花/使用水桶等）。对需要持续持有的物品（弓/盾），这只是开始。
 * - 'release'：bot.releaseItem(offhand)（若存在）—— 松开（射出箭/扔出）。
 *   注意：mineflayer 在拉满弓后自动释放；本 action 兜底处理。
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
  } else if (action === 'release') {
    // releaseItem 依赖 mineflayer 版本；不存在时回退到 deactivateItem
    const botAny = b as unknown as { releaseItem?: (offhand?: boolean) => void };
    if (typeof botAny.releaseItem === 'function') {
      botAny.releaseItem(offhand);
    } else {
      b.deactivateItem();
    }
  } else if (action === 'stop') {
    b.deactivateItem();
  }

  return { action, held: heldInfo };
};
