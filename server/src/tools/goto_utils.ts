/** 高层工具共享工具函数(由 goto_nearest / collect_item / explore_area 复用)。 */
import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { TaskStopReason } from '../task_scheduler.js';

/** 数值钳制:非法输入回退默认值。 */
export function clampNum(v: unknown, min: number, max: number, dflt: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : dflt;
}

/** 等待 pathfinder 到达或失败(path_update 仅 noPath/timeout 视为失败;500ms 轮询兜底收口)。 */
export async function waitGotoDone(bot: MCBot): Promise<TaskStopReason> {
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  if (!mf) throw new Error('waitGotoDone: bot 实例不存在');
  return await new Promise(resolve => {
    let iv: NodeJS.Timeout | null = null;
    const done = (reason: TaskStopReason) => {
      if (iv) clearInterval(iv);
      cleanup();
      resolve(reason);
    };
    const onReached = () => done('completed');
    const onPathUpdate = (results: { status?: string }) => {
      if (results?.status === 'noPath') done('path_unreachable');
      else if (results?.status === 'timeout') done('timeout');
    };
    const onEnd = () => done('bot_disconnected');
    const cleanup = () => {
      mf.removeListener('goal_reached', onReached);
      mf.removeListener('path_update', onPathUpdate);
      mf.removeListener('end', onEnd);
    };
    mf.on('goal_reached', onReached);
    mf.on('path_update', onPathUpdate);
    mf.on('end', onEnd);
    iv = setInterval(() => {
      const st = bot.getGotoState();
      if (st && !st.active) {
        done(st.lastStopReason === 'goal_reached' ? 'completed' : 'manual');
      }
    }, 500);
  });
}
