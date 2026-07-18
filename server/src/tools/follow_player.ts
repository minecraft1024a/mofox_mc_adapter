/**
 * follow_player 工具：让 bot 跟随指定玩家。
 *
 * 这是 bridge 端的 RPC 处理器（在 src/tools/index.ts 中以 method 名
 * ``follow_player`` 注册到 HANDLERS 表），由 Python 端的 Mofox Tool
 * ``FollowPlayerTool`` 通过 adapter_command -> bridge rpc 通道调用。
 *
 * 接口约定（与 Python 端 FollowPlayerTool.execute 对齐）：
 *
 *   args = { action: 'start' | 'stop' | 'status',
 *            username?: string,   // start 时必需
 *            range?:    number }   // start 时可选，默认 1
 *
 *   result:
 *     start  -> { following: true,  target: <username>, range: <n> }
 *     stop   -> { following: false, target: <username|null>, reason: <last_reason> }
 *     status -> { following: <bool>, target: <username|null>,
 *                 range: <n>, last_reason: <str>, updated_at: <ms> }
 *
 * 错误（抛异常由 ws 层包成 success=false 响应）：
 *   - username 为空（start）
 *   - bot 未连接（isOnline=false）
 *   - 目标玩家不可见（不在线 / 实体未加载）
 *
 * 注意：跟随是"长任务"——start 后 bot 会持续以 GoalFollow 跟随目标，
 * 直到 stop / 目标离开 / bot 断开。本工具不阻塞：start 立即返回，
 * 后续动作在 pathfinder 的事件循环中异步进行。
 */

import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

/**
 * follow_player RPC 处理器。在 src/tools/index.ts 中注册到 HANDLERS 表。
 *
 * 注意：本处理器无状态——所有跟随状态由 MCBot 内部维护（``_followState``），
 * 这样 bot 重连后能保留 / 重置状态，工具层无需关心 bot 生命周期。
 */
export const followPlayerHandler: RpcHandler = async (bot, args) => {
  const action = String(args?.action ?? 'start').toLowerCase();

  if (action === 'stop') {
    const before = bot.getFollowState();
    const target = before?.username ?? null;
    bot.stopFollowing('manual', true);
    return {
      following: false,
      target,
      reason: before?.lastStopReason ?? 'manual',
    };
  }

  if (action === 'status') {
    const s = bot.getFollowState();
    return {
      following: !!(s && s.active),
      target: s?.username ?? null,
      range: s?.range ?? 0,
      last_reason: s?.lastStopReason ?? '',
      updated_at: s?.updatedAt ?? 0,
    };
  }

  // action === 'start'（默认）
  const username = String(args?.username ?? '').trim();
  if (!username) throw new Error('follow_player: username 不能为空');
  if (!bot.isOnline()) throw new Error('follow_player: bot 未连接');

  // 在跟随开始前先校验目标可见，给出更精确的错误信息；
  // 若直接 startFollowing，pathfinder 会以"找不到目标"形式失败，
  // 错误信息不够具体。
  const visible = bot.getOnlinePlayers();
  if (!visible.includes(username)) {
    throw new Error(
      `follow_player: 玩家 ${username} 不在线或不在可见范围`
      + (visible.length ? `（当前可见: ${visible.join(', ')}）` : '（当前无可视玩家）')
    );
  }

  const range = clampRange(args?.range);
  bot.startFollowing(username, range);
  return { following: true, target: username, range };
};

/**
 * 将 range 归一化到 [1, 8] 区间。
 *
 * - 太小（<1）：bot 永远无法"到达"目标，会反复寻路；
 * - 太大（>8）：跟随效果不明显（玩家跑远了 bot 也不动）。
 * 默认值 1。
 */
function clampRange(raw: unknown): number {
  let n: number;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    n = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 1;
    n = parsed;
  } else {
    return 1;
  }
  n = Math.floor(n);
  if (n < 1) return 1;
  if (n > 8) return 8;
  return n;
}
