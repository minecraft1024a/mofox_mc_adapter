/** collect_item 工具:真实事件驱动的掉落物拾取。 */
import type { Bot } from 'mineflayer';
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import type { TaskStopReason } from '../task_scheduler.js';
import { clampNum } from './goto_utils.js';

interface DropEntity {
  uuid: string;
  type: string;
  objectType?: string;
  position: { x: number; y: number; z: number };
  metadata?: Record<number, any>;
}

interface CollectState {
  collected: { item: string; count: number }[];
  failed: string[];
  excluded: Set<string>;
  finish?: (reason: TaskStopReason) => void;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const PICKUP_GRACE_MS = 3000;

export const collectItemHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('collect_item: bot 未连接');
  const action = String(args?.action ?? 'collect').toLowerCase();
  const item = String(args?.item ?? '').trim();
  const maxDistance = clampNum(args?.max_distance, 1, 32, 8);
  const maxItems = clampNum(args?.max_items, 1, 16, 5);
  const timeoutMs = Number(args?._timeout_ms) || DEFAULT_TIMEOUT_MS; // 测试可注入

  if (action === 'stop') {
    bot.cancelTask(-1, 'manual'); // -1 = 当前 running(见 bot.ts cancelTask 语义)
    return { collecting: false, stop_reason: 'manual' };
  }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'collect_item' ? st.running : null;
    const state = (bot as unknown as { _collectState?: CollectState })._collectState
      ?? { collected: [], failed: [], excluded: new Set<string>() };
    return {
      collecting: !!running,
      task_id: running?.taskId ?? null,
      collected: state.collected.map(c => ({ item: c.item, count: c.count })),
      failed: state.failed,
      stop_reason: running?.stopReason ?? '',
    };
  }
  if (action !== 'collect') throw new Error(`collect_item: 未知 action '${action}'`);

  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'collect_item',
    run: () => runCollect(bot, item, maxDistance, maxItems, timeoutMs),
    // 取消时必须结束主循环,否则 cancel 后循环永续(纯排队语义下 stop = 停止当前)
    onCancel: () => { (bot as unknown as { _collectState?: CollectState })._collectState?.finish?.('manual'); },
  });
  return {
    task_id: handle.taskId,
    replaced: st0.running != null || st0.queue.length > 0,
    previous_task_id: st0.running?.taskId ?? null,
    collecting: true,
    item,
    max_distance: maxDistance,
    max_items: maxItems,
  };
};

/** 任务体:注册事件监听 → 主循环找最近掉落物走近 → 由 finish 单点收尾。 */
async function runCollect(
  bot: MCBot, item: string, maxDistance: number, maxItems: number, timeoutMs: number,
): Promise<TaskStopReason> {
  const mf = (bot as unknown as { bot: Bot | null }).bot;
  if (!mf) throw new Error('collect_item: bot 实例不存在');
  const selfUuid = mf.entity?.uuid;
  const state: CollectState = { collected: [], failed: [], excluded: new Set() };
  (bot as unknown as { _collectState?: CollectState })._collectState = state;

  let finished = false;
  let resolveDone: (r: TaskStopReason) => void = () => {};
  const done = new Promise<TaskStopReason>(r => { resolveDone = r; });
  let timer: NodeJS.Timeout | null = null;

  const cleanup = () => {
    bot.removeListener('player_collect', onCollect);
    bot.removeListener('entity_gone', onGone);
  };
  const finish = (reason: TaskStopReason) => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    cleanup();
    resolveDone(reason);
  };
  state.finish = finish;

  // 拾取事件:仅统计本人收集;item 过滤;每次拾取按物品名聚合计数,达 max_items 即完成。
  const onCollect = (payload: { collector: { uuid?: string }; collected: DropEntity }) => {
    if (payload.collector?.uuid !== selfUuid) return;
    const name = itemName(payload.collected);
    if (item && name !== item) return;
    const existing = state.collected.find(c => c.item === name);
    if (existing) existing.count += 1; else state.collected.push({ item: name, count: 1 });
    state.excluded.add(payload.collected.uuid);
    if (state.collected.reduce((s, c) => s + c.count, 0) >= maxItems) finish('completed');
  };
  // 实体消失:未拾取且未排除 → 记失败,不再尝试
  const onGone = (payload: { entity: DropEntity }) => {
    const name = itemName(payload.entity);
    if (item && name !== item) return;
    if (!state.excluded.has(payload.entity.uuid)) {
      state.failed.push(name);
      state.excluded.add(payload.entity.uuid);
    }
  };

  bot.on('player_collect', onCollect);
  bot.on('entity_gone', onGone);
  timer = setTimeout(() => finish('timeout'), timeoutMs);

  // 主循环:找最近未排除的掉落物 → 走近 → 等待拾取或失败(由 finish 收尾)
  void (async () => {
    while (!finished) {
      // mineflayer Entity 与 DropEntity 结构兼容,仅 uuid 可选性不同,过滤后断言收窄
      const selfPos = mf.entity?.position;
      const drops = Object.values(mf.entities ?? {}).filter((e: any) => {
        if (!e || e.type !== 'object' || e.objectType !== 'Item') return false;
        if (state.excluded.has(e.uuid)) return false;
        const name = itemName(e as DropEntity);
        if (item && name !== item) return false; // 指定 item 时按名过滤,避免走向非目标物品
        if (selfPos) {
          const dx = e.position.x - selfPos.x;
          const dz = e.position.z - selfPos.z;
          if (Math.hypot(dx, dz) > maxDistance) return false; // max_distance 距离过滤
        }
        return true;
      }) as DropEntity[];
      const target = findNearest(drops, selfPos);
      if (!target) {
        if (state.collected.length === 0 && state.failed.length === 0) { finish('no_target_found'); return; }
        await sleep(500); continue;
      }
      bot.startGoto(target.position.x, target.position.y, target.position.z, 1, 'block');
      await sleep(PICKUP_GRACE_MS); // 等待走近/拾取窗口
      if (!state.excluded.has(target.uuid) && !finished) {
        const stillThere = (mf.entities as Record<string, unknown>)[target.uuid];
        if (!stillThere) { state.failed.push(itemName(target)); state.excluded.add(target.uuid); }
      }
    }
  })();

  return await done;
}

function findNearest(drops: DropEntity[], from: { x: number; z: number } | null | undefined): DropEntity | null {
  let best: DropEntity | null = null;
  let bd = Infinity;
  for (const d of drops) {
    const dist = from ? Math.hypot(d.position.x - from.x, d.position.z - from.z) : 0;
    if (dist < bd) { bd = dist; best = d; }
  }
  return best;
}
function itemName(d: DropEntity): string { return (d.metadata?.[8]?.name ?? d.uuid).toString(); }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
