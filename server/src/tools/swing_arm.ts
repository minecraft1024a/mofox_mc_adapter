/**
 * swing_arm 工具：挥动手臂（动作展示）。
 *
 * 接口约定（与 Python 端 SwingArmTool.execute 对齐）：
 *
 *   args = { hand?: 'right' | 'left' }   // 默认 'right'
 *
 *   result:
 *     { swung: true, hand: 'right' | 'left' }
 *
 * 对应玩家按左键挥动手臂（不攻击，仅动作）：可用于打招呼、确认操作等
 * 社交/展示场景。mineflayer 的 swingArm 是纯客户端动作，服务器和其他
 * 玩家可以看到手臂挥动。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const swingArmHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('swing_arm: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('swing_arm: bot 实例不存在');

  const handRaw = String(args?.hand ?? 'right').trim().toLowerCase();
  const hand: 'right' | 'left' = handRaw === 'left' ? 'left' : 'right';

  b.swingArm(hand);
  return { swung: true, hand };
};
