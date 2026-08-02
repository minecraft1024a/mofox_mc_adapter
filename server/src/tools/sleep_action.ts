/**
 * sleep_action 工具：睡觉 / 醒来。
 *
 * 接口约定（与 Python 端 SleepActionTool.execute 对齐）：
 *
 *   args = { action: 'sleep' | 'wake' | 'status',  // 默认 'sleep'
 *            x?: number, y?: number, z?: number }   // sleep 时床的坐标
 *
 *   result:
 *     { action, sleeping: boolean }
 *
 * 对应玩家右键床睡觉 / 再次右键起床。夜晚或雷暴时可在床上跳过夜晚；
 * 白天/有怪物接近时睡觉会失败（服务器会拒绝）。
 *
 * 注意：
 * - sleep 需要指定床的坐标（activate_block 也可右键床，但 openContainer
 *   不会返回窗口；本工具使用 bot.sleep 更可靠）。
 * - wake 对应玩家下床；白天自动醒来时也可主动调用。
 */

import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseCoords } from '../utils.js';

export const sleepActionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('sleep_action: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('sleep_action: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'sleep').trim().toLowerCase();
  const action: 'sleep' | 'wake' | 'status' =
    actionRaw === 'wake' || actionRaw === 'status' ? actionRaw : 'sleep';

  if (action === 'status') {
    return { action, sleeping: Boolean(b.isSleeping) };
  }

  if (action === 'wake') {
    if (!b.isSleeping) throw new Error('sleep_action: bot 当前没有在睡觉');
    await b.wake();
    return { action, sleeping: false };
  }

  const pos = parseCoords(args ?? {}, 'x', 'y', 'z');
  if (!pos) throw new Error('sleep_action: sleep 需要床的坐标 x/y/z');
  const bed = b.blockAt(new Vec3(pos.x, pos.y, pos.z), false);
  if (!bed || bed.name === 'air') {
    throw new Error(`sleep_action: 坐标 (${pos.x},${pos.y},${pos.z}) 没有方块`);
  }
  if (!b.isABed(bed as never)) {
    throw new Error(`sleep_action: 坐标 (${pos.x},${pos.y},${pos.z}) 不是床`);
  }
  await b.sleep(bed as never);
  return { action, sleeping: true };
};
