/** do_task 工具:挖指定方块并拾取掉落物(真实事件计数,mined ≠ collected)。 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import type { TaskStopReason } from '../task_scheduler.js';
import { clampNum, waitGotoDone } from './goto_utils.js';

interface DoTaskState {
  mined: string[];
  collected: string[];
  startTs: number;
  finish?: (reason: TaskStopReason) => void;
}

/** 挖矿任务状态:供 status 读取(挂在 bot 上的非计划字段,由 runDoTask 写入)。 */
export const doTaskHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('do_task: bot 未连接');
  const action = String(args?.action ?? 'start').toLowerCase();
  const mf = (bot as unknown as { bot: Bot | null }).bot;

  if (action === 'stop') {
    mf?.stopDigging(); // stopDigging 是同步 void(mineflayer 原生),无 .catch
    bot.cancelTask(-1, 'manual');
    return { running: false, stop_reason: 'manual' };
  }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'do_task' ? st.running : null;
    const state = (bot as unknown as { _doTaskState?: DoTaskState })._doTaskState
      ?? { mined: [], collected: [], startTs: 0 };
    return {
      running: !!running,
      task_id: running?.taskId ?? null,
      mined: state.mined,
      collected: state.collected,
      stop_reason: running?.stopReason ?? '',
      elapsed_seconds: state.startTs ? Math.floor((Date.now() - state.startTs) / 1000) : 0,
    };
  }
  if (action !== 'start') throw new Error(`do_task: 未知 action '${action}'`);

  const target = String(args?.target ?? '').trim();
  if (!target) throw new Error('do_task: target 不能为空');
  const count = clampNum(args?.count, 1, 32, 5);
  const maxTimeMs = (Number(args?.max_time) || 60) * 1000;
  const timeoutMs = Number(args?._timeout_ms) || maxTimeMs; // 测试可注入

  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'do_task',
    run: () => runDoTask(bot, target, count, timeoutMs),
    // 取消时必须结束主循环,否则 cancel 后循环永续(stop 语义 = 停止当前)
    onCancel: () => {
      mf?.stopDigging();
      (bot as unknown as { _doTaskState?: DoTaskState })._doTaskState?.finish?.('manual');
    },
  });
  return {
    task_id: handle.taskId,
    replaced: st0.running != null || st0.queue.length > 0,
    previous_task_id: st0.running?.taskId ?? null,
    running: true,
    target,
    count,
    max_time: maxTimeMs / 1000,
  };
};

/** 任务体:注册挖掘/拾取事件监听 → 循环找目标 → 到达后挖掘;由 finish 单点收尾。 */
async function runDoTask(bot: MCBot, target: string, count: number, timeoutMs: number): Promise<TaskStopReason> {
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  if (!mf) return 'bot_disconnected';
  const state: DoTaskState = { mined: [], collected: [], startTs: Date.now() };
  (bot as unknown as { _doTaskState?: DoTaskState })._doTaskState = state;

  let finished = false;
  let resolveDone: (r: TaskStopReason) => void = () => {};
  const done = new Promise<TaskStopReason>(r => { resolveDone = r; });
  let timer: NodeJS.Timeout | null = null;

  // 挖掘完成:mineflayer 原生事件(注册在 mf 上,bot.ts 未转发);每次计数,达 count 即完成。
  const onDigDone = (block: any) => {
    if (finished) return;
    state.mined.push(block?.name ?? target);
    if (state.mined.length >= count) finish('completed');
  };
  // 拾取:MCBot 归一化事件(注册在 bot 上,同 collect_item);仅统计本人收集,物品名去重。
  const onCollect = (p: any) => {
    if (p.collector?.uuid === mf.entity?.uuid && !finished) {
      const n = p.collected?.metadata?.[8]?.name ?? 'item';
      if (!state.collected.includes(n)) state.collected.push(n);
    }
  };
  const cleanup = () => {
    mf.removeListener('diggingCompleted', onDigDone);
    bot.removeListener('player_collect', onCollect);
  };
  const finish = (reason: TaskStopReason) => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    cleanup();
    resolveDone(reason);
  };
  state.finish = finish;

  mf.on('diggingCompleted', onDigDone);
  bot.on('player_collect', onCollect);
  timer = setTimeout(() => finish('timeout'), timeoutMs);

  // 主循环:findBlocks 找最近目标 → startGoto → waitGotoDone → 挖掘;finish 是唯一出口。
  void (async () => {
    while (!finished) {
      const found = await mf.findBlocks({ matching: (b: any) => b.name === target, maxDistance: 64, count: 1 });
      if (!found[0]) { finish('no_target_found'); return; }
      const b = found[0];
      bot.startGoto(b.x, b.y, b.z, 1, 'block');
      const arrived = await waitGotoDone(bot);
      if (arrived !== 'completed' || finished) continue;
      try {
        const block = mf.blockAt(new Vec3(b.x, b.y, b.z));
        if (block) await mf.dig(block);
      } catch { /* 挖不动/被取消:跳过,继续下一轮 */ }
    }
  })();

  return await done;
}
