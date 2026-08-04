/** explore_area 工具:带缰绳的自主探索(到达才计数)。 */
import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import type { TaskStopReason } from '../task_scheduler.js';
import { clampNum, waitGotoDone } from './goto_utils.js';

interface ExploreState {
  visited: number;
  center: { x: number; z: number } | null;
  startTs: number;
  /** 任务收尾钩子:runExplore 内赋值,供 onCancel(手动 stop)结束主循环。 */
  finish?: (reason: TaskStopReason) => void;
}

interface ExploreOptions {
  center: { x: number; z: number };
  radius: number;
  durationMs: number;
  autoStop: boolean;
  rng: () => number;
}

export const exploreAreaHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('explore_area: bot 未连接');
  const action = String(args?.action ?? 'start').toLowerCase();

  if (action === 'stop') { bot.cancelTask(-1, 'manual'); return { exploring: false, stop_reason: 'manual' }; }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'explore_area' ? st.running : null;
    const state = (bot as unknown as { _exploreState?: ExploreState })._exploreState
      ?? { visited: 0, center: null, startTs: 0 };
    return {
      exploring: !!running, task_id: running?.taskId ?? null,
      visited_points: state.visited, center: state.center,
      stop_reason: running?.stopReason ?? '',
      elapsed_seconds: state.startTs ? Math.floor((Date.now() - state.startTs) / 1000) : 0,
    };
  }
  if (action !== 'start') throw new Error(`explore_area: 未知 action '${action}'`);

  // 有效中心:未指定(任一 NaN)时用当前坐标;start 返回的 center 不允许出现 NaN
  const centerX = Number(args?.center_x);
  const centerZ = Number(args?.center_z);
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  const pos = mf?.entity?.position;
  const useCurrent = !Number.isFinite(centerX) || !Number.isFinite(centerZ);
  const cx = useCurrent ? (pos?.x ?? 0) : centerX;
  const cz = useCurrent ? (pos?.z ?? 0) : centerZ;
  const radius = clampNum(args?.radius, 1, 64, 16);
  const durationMs = Number(args?._duration_ms) || clampNum(args?.duration_seconds, 5, 300, 60) * 1000; // _duration_ms 测试可注入
  const autoStop = args?.auto_stop_on_damage !== false;
  const rng = typeof args?._rng === 'function' ? (args._rng as () => number) : Math.random;

  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'explore_area',
    run: () => runExplore(bot, { center: { x: cx, z: cz }, radius, durationMs, autoStop, rng }),
    // 手动 stop(cancelTask) 时必须结束主循环,否则 cancel 后循环永续(zombie 继续 startGoto)
    onCancel: () => { (bot as unknown as { _exploreState?: ExploreState })._exploreState?.finish?.('manual'); },
  });
  return {
    task_id: handle.taskId,
    replaced: st0.running != null || st0.queue.length > 0,
    previous_task_id: st0.running?.taskId ?? null,
    exploring: true,
    center: { x: cx, z: cz },
    radius,
    duration_seconds: durationMs / 1000,
  };
};

/** 任务体:随机选点 → startGoto → waitGotoDone;到达才计数;受伤/时长由 finish 收尾。 */
async function runExplore(bot: MCBot, opts: ExploreOptions): Promise<TaskStopReason> {
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  if (!mf) throw new Error('explore_area: bot 实例不存在');
  const state: ExploreState = { visited: 0, center: opts.center, startTs: Date.now() };
  (bot as unknown as { _exploreState?: ExploreState })._exploreState = state;

  let finished = false;
  let resolveDone: (r: TaskStopReason) => void = () => {};
  const done = new Promise<TaskStopReason>(r => { resolveDone = r; });
  let timer: NodeJS.Timeout | null = null;

  const lastHealth = mf.health;
  const onHealth = () => {
    if (opts.autoStop && mf.health < lastHealth) finish('interrupted_by_damage');
  };
  const cleanup = () => { mf.removeListener('health', onHealth); };
  const finish = (reason: TaskStopReason) => {
    if (finished) return; finished = true;
    if (timer) clearTimeout(timer);
    cleanup();
    resolveDone(reason);
  };

  mf.on('health', onHealth);
  state.finish = finish; // 挂到 state 供 onCancel 调用(手动 stop 结束主循环)
  timer = setTimeout(() => finish('timeout'), opts.durationMs);

  // 主循环:半径内均匀随机选点,到达(completed)才计数,不可达不计数继续下一轮
  void (async () => {
    while (!finished) {
      const angle = opts.rng() * Math.PI * 2;
      const dist = opts.rng() * opts.radius;
      const tx = Math.floor(opts.center.x + Math.cos(angle) * dist);
      const tz = Math.floor(opts.center.z + Math.sin(angle) * dist);
      bot.startGoto(tx, mf.entity?.position.y ?? 64, tz, 2, 'xz');
      const reason = await waitGotoDone(bot);
      if (reason === 'completed') state.visited += 1;
      // path_unreachable/timeout 不计数,继续下一轮
    }
  })();

  return await done;
}
