/**
 * set_controls 工具：按键控制（移动/跳跃/潜行/冲刺等）。
 *
 * 接口约定（与 Python 端 SetControlsTool.execute 对齐）：
 *
 *   args = { action?: 'set' | 'clear' | 'clear_all' | 'status',  // 默认 'set'
 *            control?: string,  // 'forward'|'back'|'left'|'right'|'jump'|'sprint'|'sneak'
 *            state?: boolean }  // set 时：true=按下，false=松开
 *
 *   result:
 *     { action, control?, state?, controls: { forward, back, left, right, jump, sprint, sneak } }
 *
 * 对应玩家按键：W/A/S/D（前后左右）、空格（跳跃）、Shift（潜行）、Ctrl（冲刺）。
 * mineflayer 的控制状态是"持续按住"语义：set('forward', true) 后 bot 会一直前进，
 * 直到 set('forward', false) 或 clear_all。
 *
 * 注意：
 * - 按键状态在 bot 移动/飞行/游泳等场景都有意义。
 * - 与 goto_position（寻路）冲突：寻路过程中会覆盖按键状态；建议用
 *   goto_position 停止后再手动按键。
 * - 潜行（sneak）不会掉下方块边缘，适合在悬崖边操作。
 */

import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import { parseBool } from '../utils.js';

const CONTROLS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'] as const;
type Control = (typeof CONTROLS)[number];

export const setControlsHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('set_controls: bot 未连接');
  const mcBot = bot as unknown as { bot: Bot | null };
  const b = mcBot.bot;
  if (!b) throw new Error('set_controls: bot 实例不存在');

  const actionRaw = String(args?.action ?? 'set').trim().toLowerCase();
  const action: 'set' | 'clear' | 'clear_all' | 'status' =
    actionRaw === 'clear' || actionRaw === 'clear_all' || actionRaw === 'status'
      ? actionRaw
      : 'set';

  if (action === 'clear_all') {
    b.clearControlStates();
    return { action, controls: readControls(b) };
  }

  if (action === 'status') {
    return { action, controls: readControls(b) };
  }

  const controlRaw = String(args?.control ?? '').trim().toLowerCase();
  const control = controlRaw as Control;
  if (!CONTROLS.includes(control)) {
    throw new Error(`set_controls: 无效的 control '${controlRaw}'，应为 ${CONTROLS.join('/')}`);
  }

  if (action === 'clear') {
    b.setControlState(control, false);
    return { action, control, state: false, controls: readControls(b) };
  }

  // action === 'set'
  const state = parseBool(args?.state, true);
  b.setControlState(control, state);
  return { action, control, state, controls: readControls(b) };
};

function readControls(b: Bot): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const c of CONTROLS) {
    out[c] = b.getControlState(c);
  }
  return out;
}
