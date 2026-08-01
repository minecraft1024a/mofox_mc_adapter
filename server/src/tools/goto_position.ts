/**
 * goto_position 工具：让 bot 寻路到指定坐标。
 *
 * 接口约定（与 Python 端 GotoPositionTool.execute 对齐）：
 *
 *   args = { action: 'goto' | 'stop' | 'status',
 *            x?: number, y?: number, z?: number,        // goto 必需
 *            range?: number,    // 0-8，默认 0
 *            mode?: 'block' | 'xz' | 'surface' }        // 默认 'block'
 *
 *   result:
 *     goto   -> {going: true, target:{x,y,z}, range, mode}
 *     stop   -> {going: false, target:{x,y,z}|null, reason}
 *     status -> {going: bool, target:{x,y,z}|null, range, mode, last_reason, updated_at}
 *
 * 底层 pathfinder goal 由 MCBot.startGoto 设置（GoalBlock/GoalNear/GoalXZ），
 * 工具层只做参数编排与状态查询。
 */

import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const gotoPositionHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('goto_position: bot 未连接');

  const action = String(args?.action ?? 'goto').toLowerCase();

  if (action === 'stop') {
    const before = bot.getGotoState();
    bot.stopGoto('manual', true);
    return {
      going: false,
      target: before ? { x: before.x, y: before.y, z: before.z } : null,
      reason: before?.lastStopReason ?? 'manual',
    };
  }

  if (action === 'status') {
    const s = bot.getGotoState();
    return {
      going: !!(s && s.active),
      target: s ? { x: s.x, y: s.y, z: s.z } : null,
      range: s?.range ?? 0,
      mode: s?.mode ?? '',
      last_reason: s?.lastStopReason ?? '',
      updated_at: s?.updatedAt ?? 0,
    };
  }

  if (action !== 'goto') {
    throw new Error(`goto_position: 未知 action '${action}'，应为 'goto' / 'stop' / 'status'`);
  }

  // action === 'goto'：解析坐标
  const x = Number(args?.x);
  const y = Number(args?.y);
  const z = Number(args?.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(
      `goto_position: 坐标 x/y/z 必须为有限数字，收到 x=${args?.x} y=${args?.y} z=${args?.z}`,
    );
  }

  const rangeRaw = args?.range;
  let range = 0;
  if (typeof rangeRaw === 'number' && Number.isFinite(rangeRaw)) {
    range = Math.floor(rangeRaw);
  } else if (typeof rangeRaw === 'string') {
    const parsed = Number(rangeRaw);
    if (Number.isFinite(parsed)) range = Math.floor(parsed);
  }
  if (range < 0) range = 0;
  if (range > 8) range = 8;

  const modeRaw = String(args?.mode ?? 'block').toLowerCase();
  const mode: 'block' | 'xz' | 'surface' =
    modeRaw === 'block' || modeRaw === 'xz' || modeRaw === 'surface'
      ? (modeRaw as 'block' | 'xz' | 'surface')
      : 'block';

  bot.startGoto(x, y, z, range, mode);

  return {
    going: true,
    target: { x, y, z },
    range,
    mode,
  };
};
