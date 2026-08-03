/** goto_nearest 工具:寻路到最近的指定方块或实体。 */
import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { TaskStopReason } from '../task_scheduler.js';
import type { RpcHandler } from './index.js';

const clamp = (v: number, min: number, max: number, dflt: number): number => {
  const n = Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.max(min, Math.min(max, n));
};

interface ResolvedTarget {
  kind: 'block' | 'entity';
  name: string;
  x: number;
  y: number;
  z: number;
  distance: number;
}

export const gotoNearestHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('goto_nearest: bot 未连接');
  const action = String(args?.action ?? 'goto').toLowerCase();

  if (action === 'stop') {
    bot.cancelTask(-1, 'manual'); // 取消当前 running(-1 = 当前,见 bot.ts cancelTask 语义)
    return { going: false, stop_reason: 'manual' };
  }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'goto_nearest' ? st.running : null;
    return {
      going: !!running,
      task_id: running?.taskId ?? null,
      target: null,
      last_stop_reason: running?.stopReason ?? '',
    };
  }
  if (action !== 'goto') {
    throw new Error(`goto_nearest: 未知 action '${action}'`);
  }

  const target = String(args?.target ?? '').trim();
  if (!target) throw new Error('goto_nearest: target 不能为空');
  const kind = String(args?.kind ?? '').trim().toLowerCase();
  const range = clamp(Number(args?.range), 0, 8, 2);
  const maxDistance = clamp(Number(args?.max_distance), 8, 128, 64);

  // 同步预检目标:找不到如实报告 no_target_found(不抛错)
  const found = await resolveTarget(bot, target, kind, maxDistance);
  if (!found) {
    return { going: false, stop_reason: 'no_target_found', task_id: null, target: null, range };
  }

  // 调度器:入队(已有任务则排队,不抢占)并返回前置任务信息
  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'goto_nearest',
    run: () => runGotoNearest(bot, target, kind, range, maxDistance),
  });
  return {
    task_id: handle.taskId,
    replaced: st0.running != null || st0.queue.length > 0,
    previous_task_id: st0.running?.taskId ?? null,
    going: true,
    target: { name: found.name, kind: found.kind, x: found.x, y: found.y, z: found.z, distance: found.distance },
    range,
  };
};

/** 解析最近目标:kind='' 时先试 block 再试 entity;排除自身实体。 */
async function resolveTarget(
  bot: MCBot, target: string, kind: string, maxDistance: number,
): Promise<ResolvedTarget | null> {
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  if (!mf) throw new Error('goto_nearest: bot 实例不存在');
  if (!kind || kind === 'block') {
    const found = await mf.findBlocks({ matching: (b: { name?: string }) => b.name === target, maxDistance, count: 1 });
    if (found[0]) {
      const d = mf.entity?.position
        ? Math.hypot(found[0].x - mf.entity.position.x, found[0].z - mf.entity.position.z)
        : 0;
      return { kind: 'block', name: target, x: found[0].x, y: found[0].y, z: found[0].z, distance: d };
    }
  }
  if (!kind || kind === 'entity') {
    const selfUuid = mf.entity?.uuid;
    let best: any = null;
    let bestD = Infinity;
    for (const e of Object.values(mf.entities ?? {})) {
      const ent = e as any;
      if (!ent || !ent.entityType) continue;
      if (ent.uuid === selfUuid) continue;
      if (ent.entityType.name !== target) continue;
      const d = mf.entity?.position
        ? Math.hypot(ent.position.x - mf.entity.position.x, ent.position.z - mf.entity.position.z)
        : Infinity;
      if (d < bestD) { bestD = d; best = ent; }
    }
    if (best) {
      return { kind: 'entity', name: target, x: best.position.x, y: best.position.y, z: best.position.z, distance: bestD };
    }
  }
  return null;
}

/** 调度任务体:重新解析目标(入队后目标可能已变),寻路并等待完成。 */
async function runGotoNearest(
  bot: MCBot, target: string, kind: string, range: number, maxDistance: number,
): Promise<TaskStopReason> {
  const found = await resolveTarget(bot, target, kind, maxDistance);
  if (!found) return 'no_target_found';
  bot.startGoto(found.x, found.y, found.z, range, 'block');
  return await waitGotoDone(bot);
}

/** 等待 pathfinder 到达或失败(path_update 仅 noPath/timeout 视为失败)。 */
async function waitGotoDone(bot: MCBot): Promise<TaskStopReason> {
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  if (!mf) throw new Error('goto_nearest: bot 实例不存在');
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
    // 轮询兜底:每 500ms 检查 _gotoState(手动停止/goal_reached 后 pathfinder 停止)
    iv = setInterval(() => {
      const st = bot.getGotoState();
      if (st && !st.active) {
        done(st.lastStopReason === 'goal_reached' ? 'completed' : 'manual');
      }
    }, 500);
  });
}
