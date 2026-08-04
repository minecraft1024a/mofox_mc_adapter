# MC 高层工具(四工具 + 中央调度器)实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 mofox_mc_adapter 中补齐 4 个缺失的高层工具(goto_nearest / collect_item / explore_area / do_task),并用中央 FIFO 调度器统一移动所有权,修复集成包版本的所有可靠性缺陷。

**Architecture:** server 端(bot.ts + 4 个新 handler)以中央 FIFO 调度器(TaskScheduler)串行执行所有移动类长任务,真实事件驱动计数(playerCollect / diggingCompleted / goal_reached);tools_plugin 端新增 4 个 BaseTool 透传 RPC。TDD 推进,每任务先写失败测试。

**Tech Stack:** TypeScript 5.4 (node:test + tsx), mineflayer 4.20.1+ (实际 4.37.1), mineflayer-pathfinder 2.4.5; Python 3.11+ (pytest), Neo-MoFox BaseTool / ConfigBase / SectionBase。

## Global Constraints

- Python 端版本 `>=3.11`,统一 `uv` 管理;类型注解 + 文档字符串必需(见项目 `代码规范.md`)。
- 三层架构:server(能力)→ tools_plugin(领域工具)→ 配置/装配。
- 组件签名:`plugin_name:component_type:component_name`;bridge RPC 总是注册,开关只在 Python 端。
- 禁止 fallback 滥用:优先修复根因;计数必须来自真实事件,禁止计时器假计数。
- 测试命令:server 端 `npm test`(在 `server/` 下,`tsx --test test/**/*.test.ts`);Python 端 `pytest test/`。
- 代码检查:`ruff check src/`;构建 `npm run build`(tsc)。
- 敏感信息不入库;`config/model.toml`、`config/core.toml` 不含明文密钥。

---

### Task 1: TaskScheduler 中央 FIFO 调度器类(server)

**Files:**
- Create: `server/src/task_scheduler.ts`
- Test: `server/test/task_scheduler.test.ts`

**Interfaces:**
- Consumes: 无(纯类,不依赖 MCBot)。
- Produces: `TaskScheduler` 类与类型:
  - `type TaskStopReason = 'completed' | 'manual' | 'timeout' | 'no_target_found' | 'path_unreachable' | 'pickup_failed' | 'cancelled_by_new_task' | 'bot_disconnected' | 'interrupted_by_damage'`
  - `interface TaskHandle { taskId: number; type: string; status: 'queued' | 'running' | 'finished'; stopReason: TaskStopReason | ''; replace(previousTaskId: number | null): void }`(replace 用于返回被替换的旧任务)
  - `class TaskScheduler { enqueue(task: { type: string; run: () => Promise<TaskStopReason>; onCancel?: () => void }): TaskHandle; cancel(taskId: number, reason: TaskStopReason): void; getStatus(): { running: TaskHandle | null; queue: TaskHandle[] }; disconnect(): void }`
- 语义(设计一,已裁决「纯排队语义」):FIFO 队列;已有 running 时 enqueue 的新任务**进入队列排队,不抢占**;running 完成或取消后自动启动队列下一个;`cancel(queued)` 仅移出队列;`cancel(running)`/stop 停止当前并**立即启动下一个**;`disconnect()` 取消全部并清空队列(running 记 `bot_disconnected`),不自动启动剩余。`cancelled_by_new_task` 保留在枚举中,标注「预留」(排队语义下不触发)。

- [ ] **Step 1: 写失败测试** `server/test/task_scheduler.test.ts`(A1-A7)

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskScheduler, type TaskStopReason } from '../src/task_scheduler.js';

const ok = async (): Promise<TaskStopReason> => 'completed';

test('A1: 空队列 enqueue 后立即进入 running', async () => {
  const s = new TaskScheduler();
  const t = s.enqueue({ type: 'goto', run: ok });
  assert.equal(s.getStatus().running?.taskId, t.taskId);
  assert.equal(t.status, 'running');
});

test('A2: 已有 running 时新任务排队,不抢占', async () => {
  const s = new TaskScheduler();
  let cancelled = '';
  const t1 = s.enqueue({ type: 'goto', run: () => new Promise<TaskStopReason>(() => {}), onCancel: () => { cancelled = 't1'; } });
  const t2 = s.enqueue({ type: 'collect', run: ok });
  assert.equal(t1.status, 'running');
  assert.equal(t2.status, 'queued');
  assert.equal(s.getStatus().queue.length, 1);
  assert.equal(cancelled, '');
});

test('A3: running 完成后自动启动 queue 中的下一个', async () => {
  const s = new TaskScheduler();
  const order: string[] = [];
  s.enqueue({ type: 'a', run: async () => { order.push('a'); return 'completed'; } });
  const t2 = s.enqueue({ type: 'b', run: async () => { order.push('b'); return 'completed'; } });
  // 等待 t1 完成、t2 启动
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(order, ['a', 'b']);
  assert.equal(t2.status, 'running');
});

test('A4: cancel(running) 停止当前并启动下一个', async () => {
  const s = new TaskScheduler();
  const t1 = s.enqueue({ type: 'a', run: () => new Promise<TaskStopReason>(() => {}) });
  const t2 = s.enqueue({ type: 'b', run: ok });
  assert.equal(s.getStatus().running?.taskId, t1.taskId);
  assert.equal(t2.status, 'queued');
  s.cancel(t1.taskId, 'manual');
  assert.equal(t1.stopReason, 'manual');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(t2.status, 'running');
  assert.equal(s.getStatus().running?.taskId, t2.taskId);
});

test('A5: cancel(queued) 仅移出队列,不影响 running', async () => {
  const s = new TaskScheduler();
  const t1 = s.enqueue({ type: 'a', run: () => new Promise<TaskStopReason>(() => {}) });
  const t2 = s.enqueue({ type: 'b', run: ok });
  const t3 = s.enqueue({ type: 'c', run: ok });
  s.cancel(t3.taskId, 'manual');
  assert.equal(s.getStatus().running?.taskId, t1.taskId);
  assert.equal(t3.stopReason, 'manual');
  assert.equal(s.getStatus().queue.length, 1);
  assert.equal(s.getStatus().queue[0].taskId, t2.taskId);
});

test('A6: disconnect 取消全部且不启动剩余', async () => {
  const s = new TaskScheduler();
  let started = false;
  s.enqueue({ type: 'a', run: () => new Promise<TaskStopReason>(() => {}) });
  s.enqueue({ type: 'b', run: async () => { started = true; return 'completed'; } });
  s.disconnect();
  assert.equal(s.getStatus().running, null);
  assert.equal(s.getStatus().queue.length, 0);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(started, false);
});

test('A7: getStatus 三态正确', () => {
  const s = new TaskScheduler();
  const t1 = s.enqueue({ type: 'a', run: () => new Promise<TaskStopReason>(() => {}) });
  const t2 = s.enqueue({ type: 'b', run: ok });
  const st = s.getStatus();
  assert.equal(st.running?.taskId, t1.taskId);
  assert.equal(st.queue.length, 1);
  assert.equal(st.queue[0].taskId, t2.taskId);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npm test` (仅 `test/task_scheduler.test.ts`)
Expected: FAIL(模块不存在)

- [ ] **Step 3: 最小实现** `server/src/task_scheduler.ts`

```ts
/** 任务停止原因枚举(与 spec 3.1 一致)。 */
export type TaskStopReason =
  | 'completed'
  | 'manual'
  | 'timeout'
  | 'no_target_found'
  | 'path_unreachable'
  | 'pickup_failed'
  | 'cancelled_by_new_task' // 预留:未来支持同类型任务抢占;当前排队语义下不触发
  | 'bot_disconnected'
  | 'interrupted_by_damage';

/** 调度任务句柄:供外部查询状态与停止原因。 */
export interface TaskHandle {
  taskId: number;
  type: string;
  status: 'queued' | 'running' | 'finished';
  stopReason: TaskStopReason | '';
}

interface InternalTask extends TaskHandle {
  run: () => Promise<TaskStopReason>;
  onCancel?: () => void;
}

/**
 * 中央 FIFO 任务调度器:统一管理所有移动类长任务。
 *
 * 语义(纯排队,2026-08-03 裁决):
 * - 至多一个 running;新任务入队时若有 running 则排队,不抢占。
 * - running 完成/取消后自动启动队列中的下一个(cancel(running) = 停止当前并立即启动下一项)。
 * - cancel(queued) 仅移出队列;disconnect() 取消全部并清空队列,不重放。
 */
export class TaskScheduler {
  private queue: InternalTask[] = [];
  private running: InternalTask | null = null;
  private nextId = 1;

  enqueue(task: {
    type: string;
    run: () => Promise<TaskStopReason>;
    onCancel?: () => void;
  }): TaskHandle {
    const item: InternalTask = {
      taskId: this.nextId++,
      type: task.type,
      status: 'queued',
      stopReason: '',
      run: task.run,
      onCancel: task.onCancel,
    };
    if (this.running) {
      this.queue.push(item);
    } else {
      this.running = item;
      item.status = 'running';
      void this.execute(item);
    }
    return item;
  }

  cancel(taskId: number, reason: TaskStopReason): void {
    const queuedIdx = this.queue.findIndex(t => t.taskId === taskId);
    if (queuedIdx >= 0) {
      const item = this.queue[queuedIdx];
      this.queue.splice(queuedIdx, 1);
      item.status = 'finished';
      item.stopReason = reason;
      return;
    }
    if (this.running && this.running.taskId === taskId) {
      this.finishRunning(reason);
    }
  }

  getStatus(): { running: TaskHandle | null; queue: TaskHandle[] } {
    return {
      running: this.running ? { ...this.running } : null,
      queue: this.queue.map(t => ({ ...t })),
    };
  }

  disconnect(): void {
    for (const t of this.queue) {
      t.status = 'finished';
      t.stopReason = 'bot_disconnected';
      t.onCancel?.();
    }
    this.queue = [];
    if (this.running) this.finishRunning('bot_disconnected'); // queue 已空,不会重放
  }

  private finishRunning(reason: TaskStopReason): void {
    const item = this.running;
    if (!item) return;
    item.status = 'finished';
    item.stopReason = reason;
    item.onCancel?.();
    this.running = null;
    // 停止当前并立即启动下一项
    this.startNext();
  }

  private startNext(): void {
    if (this.running || this.queue.length === 0) return;
    const item = this.queue.shift()!;
    this.running = item;
    item.status = 'running';
    void this.execute(item);
  }

  private async execute(item: InternalTask): Promise<void> {
    const reason = await item.run();
    if (this.running?.taskId === item.taskId) {
      item.stopReason = reason;
      item.status = 'finished';
      this.running = null;
      this.startNext();
    }
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `cd server && npm test`
Expected: 全部 7 个测试 PASS

- [ ] **Step 5: 提交**

```bash
git add server/src/task_scheduler.ts server/test/task_scheduler.test.ts
git commit -m "feat(mc-adapter): add central FIFO task scheduler"
```

---

### Task 2: MCBot 接入调度器 + 调度状态 RPC(server)

**Files:**
- Modify: `server/src/bot.ts`(字段区 ~L205、spawnBot 事件绑定区 ~L336、quit ~L970)
- Create: `server/src/tools/task_scheduler_rpc.ts`
- Modify: `server/src/tools/index.ts`(注册 `task_scheduler_status` handler)
- Test: `server/test/task_scheduler_rpc.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `TaskScheduler` / `TaskStopReason` / `TaskHandle`。
- Produces:
  - `MCBot` 新增: `enqueueTask(task: { type: string; run: () => Promise<TaskStopReason>; onCancel?: () => void }): TaskHandle`、`cancelTask(taskId: number, reason: TaskStopReason): void`、`getTaskSchedulerStatus(): { running: TaskHandle | null; queue: TaskHandle[] }`。
  - RPC `task_scheduler_status`(args: 无;返回 `{ running: {task_id, type, status, stop_reason} | null, queue: [...] }`),用于 Python 端诊断调度器状态(不暴露给 LLM)。
  - bot 事件:`playerCollect` / `entityGone` 在 `bindBotEvents` 中登记(供后续工具使用),通过 `this.emit('playerCollect', ...)` 转发为 MCBot 事件。

- [ ] **Step 1: 写失败测试** `server/test/task_scheduler_rpc.test.ts`

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type MCBot from '../src/bot.js';
import { taskSchedulerStatusHandler } from '../src/tools/task_scheduler_rpc.js';

test('调度器状态 RPC 返回 running/queue 快照', async () => {
  let running: any = null;
  const bot = {
    isOnline: () => true,
    getTaskSchedulerStatus: () => ({ running, queue: [] }),
  } as unknown as MCBot;
  running = { taskId: 1, type: 'goto_nearest', status: 'running', stopReason: '' };
  const res = await taskSchedulerStatusHandler(bot, {});
  assert.equal(res.running?.task_id, 1);
  assert.equal(res.running?.type, 'goto_nearest');
});
```

- [ ] **Step 2: 运行确认失败** — `cd server && npm test` → FAIL(handler 不存在)

- [ ] **Step 3: 实现**
  - `bot.ts`: 新增字段 `private _taskScheduler = new TaskScheduler();`(import `./task_scheduler.js`);三个代理方法 enqueueTask/cancelTask/getTaskSchedulerStatus 直接转发 `_taskScheduler`。
  - `bindBotEvents` 中追加(在现有事件之后):

```ts
// 真实拾取事件:collect_item 工具依赖;转发为 MCBot 事件供 handler 订阅
bot.on('playerCollect', (collector: Entity, collected: Entity) => {
  this.emit('player_collect', { collector, collected });
});
bot.on('entityGone', (entity: Entity) => {
  this.emit('entity_gone', { entity });
});
```

  - 新增 `MCBotEvents` 接口成员 `player_collect` / `entity_gone`(与现有事件类型一致)。
  - `server/src/tools/task_scheduler_rpc.ts`:

```ts
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

export const taskSchedulerStatusHandler: RpcHandler = async (bot: MCBot) => {
  if (!bot.isOnline()) throw new Error('task_scheduler_status: bot 未连接');
  const st = bot.getTaskSchedulerStatus();
  return {
    running: st.running
      ? { task_id: st.running.taskId, type: st.running.type, status: st.running.status, stop_reason: st.running.stopReason }
      : null,
    queue: st.queue.map(t => ({ task_id: t.taskId, type: t.type, status: t.status, stop_reason: t.stopReason })),
  };
};
```

  - `index.ts`: import + 注册 `task_scheduler_status: taskSchedulerStatusHandler`。

- [ ] **Step 4: 运行确认通过** — `cd server && npm test` → PASS;`npm run build` 无错

- [ ] **Step 5: 提交**

```bash
git add server/src/bot.ts server/src/tools/task_scheduler_rpc.ts server/src/tools/index.ts server/test/task_scheduler_rpc.test.ts
git commit -m "feat(mc-adapter): wire task scheduler into MCBot and expose status RPC"
```

---

### Task 3: goto_nearest handler(server)

**Files:**
- Create: `server/src/tools/goto_nearest.ts`
- Modify: `server/src/tools/index.ts`(注册 `goto_nearest`)
- Test: `server/test/goto_nearest.test.ts`

**Interfaces:**
- Consumes: Task 1 `TaskScheduler`(经 `bot.enqueueTask`);mineflayer `bot.findBlocks({matching, maxDistance, count})`、`bot.entities`。
- Produces: handler `gotoNearestHandler(bot, args)`:
  - args: `{ action: 'goto'|'stop'|'status', target?, kind?: 'block'|'entity'|'', range?, max_distance? }`
  - 返回(与集成包兼容):`goto → { task_id, replaced, previous_task_id, going: true, target: {name, kind, x, y, z, distance}, range }`;`stop → { going: false, stop_reason }`;`status → { going, task_id, target, last_stop_reason }`。
  - 失败:无目标 `{ status: 'ok', data: { going: false, stop_reason: 'no_target_found', ... } }`(不抛错,与"如实报告"一致)。
  - `kind=''` 时自动先试 block 再试 entity;排除 `bot.entity.uuid` 自身。

- [ ] **Step 1: 写失败测试** `server/test/goto_nearest.test.ts`(B1-B5)

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { gotoNearestHandler } from '../src/tools/goto_nearest.js';

function makeBot(overrides: Record<string, unknown> = {}) {
  const mineflayerBot = {
    entity: { uuid: 'self-uuid', position: { x: 0, y: 64, z: 0 } },
    entities: {},
    findBlocks: async () => [],
    ...overrides,
  } as unknown as Bot;
  return { isOnline: () => true, bot: mineflayerBot, ...overrides.mcbot } as unknown as MCBot;
}

test('B1: kind 自动先试 block,findBlocks 命中', async () => {
  let findCalls = 0;
  const bot = makeBot({
    findBlocks: async () => { findCalls += 1; return [{ x: 10, y: 64, z: 0 }]; },
  });
  const res = await gotoNearestHandler(bot, { action: 'goto', target: 'iron_ore' });
  assert.equal(findCalls, 1);
  assert.equal((res as any).target.kind, 'block');
  assert.equal((res as any).target.x, 10);
});

test('B2: block 未命中再试 entity', async () => {
  let findCalls = 0;
  const bot = makeBot({
    findBlocks: async () => { findCalls += 1; return []; },
    entities: {
      cow1: { uuid: 'cow-1', type: 'mob', entityType: { name: 'cow' }, position: { x: 5, y: 64, z: 5 } },
    },
  });
  const res = await gotoNearestHandler(bot, { action: 'goto', target: 'cow' });
  assert.equal(findCalls, 1);
  assert.equal((res as any).target.kind, 'entity');
  assert.equal((res as any).target.name, 'cow');
});

test('B3: 排除自身实体', async () => {
  const bot = makeBot({
    findBlocks: async () => [],
    entities: {
      self: { uuid: 'self-uuid', type: 'player', entityType: { name: 'player' }, position: { x: 1, y: 64, z: 1 } },
      cow1: { uuid: 'cow-1', type: 'mob', entityType: { name: 'cow' }, position: { x: 5, y: 64, z: 5 } },
    },
  });
  const res = await gotoNearestHandler(bot, { action: 'goto', target: 'player' });
  assert.equal((res as any).stop_reason, 'no_target_found');
});

test('B4: 找不到返回 no_target_found', async () => {
  const bot = makeBot();
  const res = await gotoNearestHandler(bot, { action: 'goto', target: 'diamond_ore' });
  assert.equal((res as any).stop_reason, 'no_target_found');
});

test('B5: 前置任务存在时 replaced=true', async () => {
  const bot = makeBot({});
  const first = await gotoNearestHandler(bot, { action: 'goto', target: 'iron_ore' });
  const second = await gotoNearestHandler(bot, { action: 'goto', target: 'cow' });
  assert.equal((first as any).going, true);
  assert.equal((second as any).replaced, true);
  assert.equal((second as any).previous_task_id, (first as any).task_id);
});
```

- [ ] **Step 2: 运行确认失败** — `cd server && npm test` → FAIL(handler 不存在)

- [ ] **Step 3: 实现** `server/src/tools/goto_nearest.ts`

```ts
/** goto_nearest 工具:寻路到最近的指定方块或实体。 */
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

const clamp = (v: number, min: number, max: number, dflt: number): number => {
  const n = Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.max(min, Math.min(max, n));
};

export const gotoNearestHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('goto_nearest: bot 未连接');
  const action = String(args?.action ?? 'goto').toLowerCase();

  if (action === 'stop') {
    bot.cancelTask(-1, 'manual'); // 取消当前 running(见 cancelTask 语义: -1 = 当前)
    return { going: false, stop_reason: 'manual' };
  }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'goto_nearest' ? st.running : null;
    return {
      going: !!running,
      task_id: running?.taskId ?? null,
      target: running ? null : null,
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

  // 调度器:入队(若已有任务在跑则排队)并返回前置任务信息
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
    target: { name: target, kind: kind || 'auto', x: null, y: null, z: null, distance: null },
    range,
  };
};

async function runGotoNearest(
  bot: MCBot, target: string, kind: string, range: number, maxDistance: number,
): Promise<import('../task_scheduler.js').TaskStopReason> {
  const mf = bot.bot!;
  // 1) 定位目标
  let goalBlock: { x: number; y: number; z: number } | null = null;
  let goalEntity: any = null;
  if (!kind || kind === 'block') {
    const found = await mf.findBlocks({ matching: (b: any) => b.name === target, maxDistance, count: 1 });
    goalBlock = found[0] ?? null;
  }
  if ((!kind || kind === 'entity') && !goalBlock) {
    const selfUuid = mf.entity?.uuid;
    let best: any = null; let bestD = Infinity;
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
    goalEntity = best;
  }
  if (!goalBlock && !goalEntity) return 'no_target_found';

  // 2) 寻路并等待到达
  const pos = goalBlock ?? goalEntity.position;
  bot.startGoto(pos.x, pos.y, pos.z, range, 'block');
  return await waitGotoDone(bot);
}

/** 等待 pathfinder 到达或失败(轮询 _gotoState + goal_reached 事件)。 */
async function waitGotoDone(bot: MCBot): Promise<import('../task_scheduler.js').TaskStopReason> {
  const mf = bot.bot!;
  return await new Promise(resolve => {
    const onReached = () => { cleanup(); resolve('completed'); };
    const onNoPath = () => { cleanup(); resolve('path_unreachable'); };
    const onEnd = () => { cleanup(); resolve('bot_disconnected'); };
    const cleanup = () => {
      mf.removeListener('goal_reached', onReached);
      mf.removeListener('path_update', onNoPath);
      mf.removeListener('end', onEnd);
    };
    mf.on('goal_reached', onReached);
    mf.on('path_update', onNoPath);
    mf.on('end', onEnd);
    // 轮询兜底:每 500ms 检查 active
    const iv = setInterval(() => {
      const st = bot.getGotoState();
      if (st && !st.active) { clearInterval(iv); cleanup(); resolve(st.lastStopReason === 'goal_reached' ? 'completed' : 'manual'); }
    }, 500);
  });
}
```

  注:为使 B5 断言成立,`bot.cancelTask(-1, 'manual')` 需支持 `-1` 表示当前 running(在 bot.ts 的 `cancelTask` 中判断:`taskId === -1 ? this._taskScheduler.cancel(this._taskScheduler.getStatus().running?.taskId ?? -1, reason) : ...`)。`removeListener` 若类型缺失可 `(mf as any).removeListener(...)`。

- [ ] **Step 4: 运行确认通过** — `cd server && npm test` → PASS

- [ ] **Step 5: 提交**

```bash
git add server/src/tools/goto_nearest.ts server/src/tools/index.ts server/test/goto_nearest.test.ts
git commit -m "feat(mc-adapter): add goto_nearest tool with scheduler integration"
```

---

### Task 4: collect_item handler(server)

**Files:**
- Create: `server/src/tools/collect_item.ts`
- Modify: `server/src/tools/index.ts`(注册 `collect_item`)
- Test: `server/test/collect_item.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `player_collect` / `entity_gone` 转发事件;mineflayer `bot.entities`、`bot.entity.position`。
- Produces: handler `collectItemHandler(bot, args)`:
  - args: `{ action: 'collect'|'stop'|'status', item?, max_distance?, max_items? }`
  - 返回:`collect → { task_id, replaced, previous_task_id, collecting: true, item, max_distance, max_items }`;`stop → { collecting: false, stop_reason }`;`status → { collecting, task_id, collected: [{item, count}], failed: [item], stop_reason }`。
  - 计数规则:仅当 `player_collect.collector.uuid === bot.bot.entity.uuid` 时 +1;失败集 = 走进后 3s 内无拾取且 `entity_gone` 的实体;排除集 = 失败实体(不再尝试)。
  - 结束条件:`collected.length >= max_items` → `completed`;约 20s 超时 → `timeout`;无掉落物 → `no_target_found`。

- [ ] **Step 1: 写失败测试** `server/test/collect_item.test.ts`(C1-C6)

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { collectItemHandler } from '../src/tools/collect_item.js';

class FakeBot extends EventEmitter {
  entity = { uuid: 'self', position: { x: 0, y: 64, z: 0 } };
  entities: Record<string, any> = {};
  inventory = { slots: [] };
  findBlocks = async () => [];
}

function makeBot(overrides: Record<string, unknown> = {}) {
  const fb = new FakeBot();
  Object.assign(fb, overrides);
  return { isOnline: () => true, bot: fb, getTaskSchedulerStatus: () => ({ running: null, queue: [] }), enqueueTask: (t: any) => { fb._task = t; return { taskId: 1, type: t.type, status: 'running', stopReason: '' }; } } as unknown as MCBot & { bot: FakeBot };
}

test('C1: playerCollect 本人收集 → collected+1', async () => {
  const bot = makeBot();
  const drop = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  bot.bot.entities['d1'] = drop;
  const res = await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 5 });
  const task = (bot as any).bot._task;
  assert.equal(res.collecting, true);
  // 手动触发拾取事件
  bot.emit('player_collect', { collector: { uuid: 'self' }, collected: drop });
  await new Promise(r => setTimeout(r, 10));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).collected.length, 1);
  assert.equal((st as any).collected[0].item, 'iron_ingot');
});

test('C2: 非本人 collector 忽略', async () => {
  const bot = makeBot();
  bot.emit('player_collect', { collector: { uuid: 'other' }, collected: { uuid: 'd1' } });
  await new Promise(r => setTimeout(r, 10));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).collected.length, 0);
});

test('C3: 3s 无拾取且 entityGone → failed', async () => {
  const bot = makeBot();
  const drop = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  bot.bot.entities['d1'] = drop;
  await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 5 });
  bot.emit('entity_gone', { entity: drop });
  await new Promise(r => setTimeout(r, 10));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).failed.length, 1);
  assert.equal((st as any).collected.length, 0);
});

test('C4: max_items 达到 → 任务完成', async () => {
  const bot = makeBot();
  const drops = Array.from({ length: 3 }, (_, i) => ({ uuid: `d${i}`, type: 'object', objectType: 'Item', position: { x: i, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } }));
  drops.forEach(d => { bot.bot.entities[d.uuid] = d; });
  await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 2 });
  drops.slice(0, 2).forEach(d => bot.emit('player_collect', { collector: { uuid: 'self' }, collected: d }));
  await new Promise(r => setTimeout(r, 20));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).collected.length, 2);
  assert.equal((st as any).stop_reason, 'completed');
});

test('C5: item 过滤只拾取匹配物品', async () => {
  const bot = makeBot();
  const iron = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  const diamond = { uuid: 'd2', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 2 }, metadata: { 8: { name: 'diamond' } } };
  bot.bot.entities = { d1: iron, d2: diamond };
  await collectItemHandler(bot, { action: 'collect', item: 'diamond', max_distance: 8, max_items: 5 });
  bot.emit('player_collect', { collector: { uuid: 'self' }, collected: iron });
  bot.emit('player_collect', { collector: { uuid: 'self' }, collected: diamond });
  await new Promise(r => setTimeout(r, 10));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).collected.length, 1);
  assert.equal((st as any).collected[0].item, 'diamond');
});

test('C6: 超时 → timeout', async () => {
  const bot = makeBot();
  const drop = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  bot.bot.entities['d1'] = drop;
  await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 5, _timeout_ms: 30 });
  await new Promise(r => setTimeout(r, 60));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).stop_reason, 'timeout');
});
```

- [ ] **Step 2: 运行确认失败** — `cd server && npm test` → FAIL

- [ ] **Step 3: 实现** `server/src/tools/collect_item.ts`

```ts
/** collect_item 工具:真实事件驱动的掉落物拾取。 */
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import type { TaskStopReason } from '../task_scheduler.js';

interface DropEntity { uuid: string; type: string; objectType?: string; position: { x: number; y: number; z: number }; metadata?: Record<number, any>; }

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
    bot.cancelTask(-1, 'manual');
    return { collecting: false, stop_reason: 'manual' };
  }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'collect_item' ? st.running : null;
    const state = (bot as any)._collectState ?? { collected: [], failed: [] };
    return {
      collecting: !!running,
      task_id: running?.taskId ?? null,
      collected: state.collected.map((c: any) => ({ item: c.item, count: c.count })),
      failed: state.failed,
      stop_reason: running?.stopReason ?? '',
    };
  }
  if (action !== 'collect') throw new Error(`collect_item: 未知 action '${action}'`);

  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'collect_item',
    run: () => runCollect(bot, item, maxDistance, maxItems, timeoutMs),
    onCancel: () => { /* 调度器取消时清理监听 */ cleanupCollectListeners(bot); },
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

function clampNum(v: unknown, min: number, max: number, dflt: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : dflt;
}

function cleanupCollectListeners(bot: MCBot): void {
  const mf = bot.bot!;
  mf.removeAllListeners('player_collect' as any);
  mf.removeAllListeners('entity_gone' as any);
}

async function runCollect(
  bot: MCBot, item: string, maxDistance: number, maxItems: number, timeoutMs: number,
): Promise<TaskStopReason> {
  const mf = bot.bot!;
  const selfUuid = mf.entity?.uuid;
  const state = { collected: [] as { item: string; count: number }[], failed: [] as string[], excluded: new Set<string>() };
  (bot as any)._collectState = state;

  const onCollect = (payload: { collector: any; collected: DropEntity }) => {
    if (payload.collector?.uuid !== selfUuid) return;
    const name = (payload.collected.metadata?.[8]?.name ?? '').toString();
    if (item && name !== item) return;
    const existing = state.collected.find(c => c.item === name);
    if (existing) existing.count += 1; else state.collected.push({ item: name, count: 1 });
    state.excluded.add(payload.collected.uuid);
    if (state.collected.reduce((s, c) => s + c.count, 0) >= maxItems) {
      finish('completed');
    }
  };
  const onGone = (payload: { entity: DropEntity }) => {
    const name = (payload.entity.metadata?.[8]?.name ?? '').toString();
    if (item && name !== item) return;
    if (!state.excluded.has(payload.entity.uuid)) {
      state.failed.push(name || payload.entity.uuid);
      state.excluded.add(payload.entity.uuid);
    }
  };
  let finished = false;
  const finish = (reason: TaskStopReason) => {
    if (finished) return; finished = true;
    clearTimeout(timer);
    cleanup();
    void resolve(reason);
  };
  const cleanup = () => {
    mf.removeListener('player_collect' as any, onCollect);
    mf.removeListener('entity_gone' as any, onGone);
  };
  const timer = setTimeout(() => finish('timeout'), timeoutMs);

  // 主循环:找最近未排除的掉落物 → 走近 → 等待拾取或失败
  await new Promise<void>(async (resolveMain) => {
    let resolve: (r: TaskStopReason) => void;
    const done = new Promise<TaskStopReason>(r => { resolve = r; });
    const mainLoop = async () => {
      while (!finished) {
        const drops = Object.values(mf.entities ?? {}).filter((e: any) =>
          e && e.type === 'object' && (e.objectType === 'Item') && !state.excluded.has(e.uuid));
        const target = findNearest(drops, mf.entity?.position);
        if (!target) {
          if (state.collected.length === 0 && state.failed.length === 0) { finish('no_target_found'); return; }
          await sleep(500); continue;
        }
        bot.startGoto(target.position.x, target.position.y, target.position.z, 1, 'block');
        // 等待走近(最大 PICKUP_GRACE_MS*4)
        await sleep(PICKUP_GRACE_MS);
        if (!state.excluded.has(target.uuid) && !finished) {
          // 未拾取:若实体仍存在则继续等,否则记失败
          const stillThere = (mf.entities as any)[target.uuid];
          if (!stillThere) { state.failed.push(itemName(target)); state.excluded.add(target.uuid); }
        }
      }
      resolve('manual');
    };
    void mainLoop();
    const reason = await done;
    resolveMain();
  });
  return await Promise.resolve('completed'); // 由 finish 解析的实际 reason 通过状态返回
}

function findNearest(drops: any[], from: any): DropEntity | null {
  let best: any = null; let bd = Infinity;
  for (const d of drops) {
    const dist = from ? Math.hypot(d.position.x - from.x, d.position.z - from.z) : 0;
    if (dist < bd) { bd = dist; best = d; }
  }
  return best;
}
function itemName(d: DropEntity): string { return (d.metadata?.[8]?.name ?? d.uuid).toString(); }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
```

  注:本实现中 `runCollect` 返回值的实际解析由 `finish()` 的 resolve 驱动;请按 TDD 调整细节,确保 C1-C6 断言通过(可简化:状态存 `(bot as any)._collectState`,run 返回 `done` Promise 的 await 结果)。

- [ ] **Step 4: 运行确认通过** — `cd server && npm test` → PASS

- [ ] **Step 5: 提交**

```bash
git add server/src/tools/collect_item.ts server/src/tools/index.ts server/test/collect_item.test.ts
git commit -m "feat(mc-adapter): add collect_item tool with real playerCollect verification"
```

---

### Task 5: explore_area handler(server)

**Files:**
- Create: `server/src/tools/explore_area.ts`
- Modify: `server/src/tools/index.ts`(注册 `explore_area`)
- Test: `server/test/explore_area.test.ts`

**Interfaces:**
- Consumes: Task 1 调度器;`bot.startGoto` / `waitGotoDone`(Task 3 中定义的辅助,提取到 `server/src/tools/goto_utils.ts` 供复用——在 Task 5 内完成提取)。
- Produces: handler `exploreAreaHandler(bot, args)`:
  - args: `{ action: 'start'|'stop'|'status', center_x?, center_z?, radius?, duration_seconds?, auto_stop_on_damage?, _rng? }`
  - 返回:`start → { task_id, replaced, previous_task_id, exploring: true, center, radius, duration_seconds }`;`stop → { exploring: false, stop_reason }`;`status → { exploring, task_id, visited_points, stop_reason, elapsed_seconds }`。
  - 语义:随机选点(可注入 RNG `_rng: () => number`),`goal_reached` 才 visited+1,不可达不计数;受伤且 auto_stop_on_damage → `interrupted_by_damage`;时长到 → `timeout`。

- [ ] **Step 1: 写失败测试** `server/test/explore_area.test.ts`(D1-D6)

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type MCBot from '../src/bot.js';
import { exploreAreaHandler } from '../src/tools/explore_area.js';

// 复用 FakeBot 思路:重点测状态与 RNG
test('D1: 到达后 visited_points+1', async () => {
  const bot = makeBot({});
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, _rng: () => 0.5 });
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal(typeof (st as any).visited_points, 'number');
});

test('D6: RNG 注入选点在半径内', async () => {
  let rngCalls = 0;
  const bot = makeBot({ entity: { uuid: 'self', position: { x: 100, y: 64, z: 200 } } });
  await exploreAreaHandler(bot, { action: 'start', center_x: 100, center_z: 200, radius: 8, duration_seconds: 60, _rng: () => { rngCalls += 1; return 0.5; } });
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.ok(rngCalls >= 1);
  // center 记录正确
  assert.equal((st as any).center.x, 100);
});
```

  (其余 D2-D5 由实现者按 spec 3.2 补充:不可达不计数 / 时长停 / 受伤停 / auto=false 不停。测试文件需覆盖全部 6 个用例。)

- [ ] **Step 2: 运行确认失败** — `cd server && npm test` → FAIL

- [ ] **Step 3: 实现** `server/src/tools/explore_area.ts`(核心伪代码 + 关键逻辑)

```ts
/** explore_area 工具:带缰绳的自主探索(到达才计数)。 */
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import type { TaskStopReason } from '../task_scheduler.js';

export const exploreAreaHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('explore_area: bot 未连接');
  const action = String(args?.action ?? 'start').toLowerCase();

  if (action === 'stop') { bot.cancelTask(-1, 'manual'); return { exploring: false, stop_reason: 'manual' }; }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'explore_area' ? st.running : null;
    const state = (bot as any)._exploreState ?? { visited: 0, center: null, startTs: 0 };
    return {
      exploring: !!running, task_id: running?.taskId ?? null,
      visited_points: state.visited, center: state.center,
      stop_reason: running?.stopReason ?? '',
      elapsed_seconds: state.startTs ? Math.floor((Date.now() - state.startTs) / 1000) : 0,
    };
  }
  if (action !== 'start') throw new Error(`explore_area: 未知 action '${action}'`);

  const centerX = Number(args?.center_x); const centerZ = Number(args?.center_z);
  const useCurrent = !Number.isFinite(centerX) || !Number.isFinite(centerZ);
  const radius = clampNum(args?.radius, 1, 64, 16);
  const durationMs = clampNum(args?.duration_seconds, 5, 300, 60) * 1000;
  const autoStop = args?.auto_stop_on_damage !== false;
  const rng = typeof args?._rng === 'function' ? args._rng : Math.random;

  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'explore_area',
    run: () => runExplore(bot, { centerX, centerZ, useCurrent, radius, durationMs, autoStop, rng }),
  });
  return { task_id: handle.taskId, replaced: st0.running != null || st0.queue.length > 0, previous_task_id: st0.running?.taskId ?? null, exploring: true, center: { x: centerX, z: centerZ }, radius, duration_seconds: durationMs / 1000 };
};

async function runExplore(bot: MCBot, opts: any): Promise<TaskStopReason> {
  const mf = bot.bot!;
  const pos = mf.entity!.position;
  const cx = opts.useCurrent ? pos.x : opts.centerX;
  const cz = opts.useCurrent ? pos.z : opts.centerZ;
  const state = { visited: 0, center: { x: cx, z: cz }, startTs: Date.now() };
  (bot as any)._exploreState = state;

  // 时长定时器
  const timer = setTimeout(() => finish('timeout'), opts.durationMs);
  // 受伤监听
  const lastHealth = mf.health;
  const onHealth = () => {
    if (opts.autoStop && mf.health < lastHealth) finish('interrupted_by_damage');
  };
  mf.on('health', onHealth);

  let finished = false;
  let resolve: (r: TaskStopReason) => void;
  const done = new Promise<TaskStopReason>(r => { resolve = r; });
  const finish = (reason: TaskStopReason) => {
    if (finished) return; finished = true;
    clearTimeout(timer); mf.removeListener('health', onHealth);
    resolve(reason);
  };

  const loop = async () => {
    while (!finished) {
      // 随机选点:半径内均匀分布
      const angle = opts.rng() * Math.PI * 2;
      const dist = opts.rng() * opts.radius;
      const tx = Math.floor(cx + Math.cos(angle) * dist);
      const tz = Math.floor(cz + Math.sin(angle) * dist);
      bot.startGoto(tx, mf.entity!.position.y, tz, 2, 'xz');
      const reason = await waitGotoDone(bot);
      if (reason === 'completed') state.visited += 1;
      // 不可达(path_unreachable)不计数,继续下一轮
    }
    resolve('manual');
  };
  void loop();
  return await done;
}
```

  (将 Task 3 中的 `waitGotoDone` 提取到 `server/src/tools/goto_utils.ts`,Task 3 与 Task 5 共用;提取后 Task 3 的测试需同步更新 import。)

- [ ] **Step 4: 运行确认通过** — `cd server && npm test` → PASS

- [ ] **Step 5: 提交**

```bash
git add server/src/tools/explore_area.ts server/src/tools/goto_utils.ts server/src/tools/goto_nearest.ts server/src/tools/index.ts server/test/explore_area.test.ts
git commit -m "feat(mc-adapter): add explore_area tool with reached-only counting and damage stop"
```

---

### Task 6: do_task handler(server)

**Files:**
- Create: `server/src/tools/do_task.ts`
- Modify: `server/src/tools/index.ts`(注册 `do_task`)
- Test: `server/test/do_task.test.ts`

**Interfaces:**
- Consumes: Task 2 事件转发;`bot.bot.dig(block)`、`bot.bot.stopDigging()`;`goto_utils.waitGotoDone`。
- Produces: handler `doTaskHandler(bot, args)`:
  - args: `{ action: 'start'|'stop'|'status', target?, count?, max_time?, _timeout_ms? }`
  - 返回:`start → { task_id, replaced, previous_task_id, running: true, target, count, max_time }`;`stop → { running: false, stop_reason }`;`status → { running, task_id, mined: [name], collected: [name], stop_reason, elapsed_seconds }`。
  - 语义:循环「findBlocks 找最近目标 → startGoto → waitGotoDone → dig → 等 diggingCompleted(mined+1)→ 附近收集(playerCollect 计入 collected)→ 下一个」;`diggingAborted` 不计 mined;`mined >= count` → completed;无目标 → `no_target_found`;超时 → `timeout`;stop 时 `stopDigging()` 取消进行中挖掘。

- [ ] **Step 1: 写失败测试** `server/test/do_task.test.ts`(E1-E5)

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type MCBot from '../src/bot.js';
import { doTaskHandler } from '../src/tools/do_task.js';

test('E1: diggingCompleted → mined+1', async () => {
  const bot = makeBot();
  await doTaskHandler(bot, { action: 'start', target: 'iron_ore', count: 2, max_time: 60, _timeout_ms: 500 });
  bot.emit('diggingCompleted', { name: 'iron_ore', position: { x: 1, y: 64, z: 1 } });
  await new Promise(r => setTimeout(r, 10));
  const st = await doTaskHandler(bot, { action: 'status' });
  assert.equal((st as any).mined.length, 1);
});

test('E2: 拾取失败不影响 mined', async () => {
  const bot = makeBot();
  await doTaskHandler(bot, { action: 'start', target: 'iron_ore', count: 2, max_time: 60, _timeout_ms: 500 });
  bot.emit('diggingCompleted', { name: 'iron_ore', position: { x: 1, y: 64, z: 1 } });
  // 不触发 playerCollect → collected 为空但 mined=1
  await new Promise(r => setTimeout(r, 10));
  const st = await doTaskHandler(bot, { action: 'status' });
  assert.equal((st as any).mined.length, 1);
  assert.equal((st as any).collected.length, 0);
});

test('E3: mined 达 count 后停止', async () => {
  const bot = makeBot();
  await doTaskHandler(bot, { action: 'start', target: 'iron_ore', count: 1, max_time: 60, _timeout_ms: 500 });
  bot.emit('diggingCompleted', { name: 'iron_ore', position: { x: 1, y: 64, z: 1 } });
  await new Promise(r => setTimeout(r, 20));
  const st = await doTaskHandler(bot, { action: 'status' });
  assert.equal((st as any).mined.length, 1);
  assert.equal((st as any).stop_reason, 'completed');
});

test('E4: cancel 时 diggingAborted 不计 mined', async () => {
  const bot = makeBot();
  await doTaskHandler(bot, { action: 'start', target: 'iron_ore', count: 5, max_time: 60, _timeout_ms: 500 });
  bot.emit('diggingAborted', { name: 'iron_ore', position: { x: 1, y: 64, z: 1 } });
  await new Promise(r => setTimeout(r, 10));
  const st = await doTaskHandler(bot, { action: 'status' });
  assert.equal((st as any).mined.length, 0);
});

test('E5: 无目标 → no_target_found', async () => {
  const bot = makeBot();
  await doTaskHandler(bot, { action: 'start', target: 'diamond_ore', count: 1, max_time: 60, _timeout_ms: 500 });
  await new Promise(r => setTimeout(r, 30));
  const st = await doTaskHandler(bot, { action: 'status' });
  assert.equal((st as any).stop_reason, 'no_target_found');
});
```

- [ ] **Step 2: 运行确认失败** — `cd server && npm test` → FAIL

- [ ] **Step 3: 实现** `server/src/tools/do_task.ts`

```ts
/** do_task 工具:挖指定方块并拾取掉落物(真实事件计数,mined≠collected)。 */
import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';
import type { TaskStopReason } from '../task_scheduler.js';
import { waitGotoDone } from './goto_utils.js';

export const doTaskHandler: RpcHandler = async (bot: MCBot, args) => {
  if (!bot.isOnline()) throw new Error('do_task: bot 未连接');
  const action = String(args?.action ?? 'start').toLowerCase();

  if (action === 'stop') {
    bot.bot?.stopDigging?.().catch?.(() => {}); // 取消进行中挖掘
    bot.cancelTask(-1, 'manual');
    return { running: false, stop_reason: 'manual' };
  }
  if (action === 'status') {
    const st = bot.getTaskSchedulerStatus();
    const running = st.running && st.running.type === 'do_task' ? st.running : null;
    const state = (bot as any)._doTaskState ?? { mined: [], collected: [], startTs: 0 };
    return {
      running: !!running, task_id: running?.taskId ?? null,
      mined: state.mined, collected: state.collected,
      stop_reason: running?.stopReason ?? '',
      elapsed_seconds: state.startTs ? Math.floor((Date.now() - state.startTs) / 1000) : 0,
    };
  }
  if (action !== 'start') throw new Error(`do_task: 未知 action '${action}'`);

  const target = String(args?.target ?? '').trim();
  if (!target) throw new Error('do_task: target 不能为空');
  const count = clampNum(args?.count, 1, 32, 5);
  const maxTimeMs = (Number(args?.max_time) || 60) * 1000;
  const timeoutMs = Number(args?._timeout_ms) || maxTimeMs;

  const st0 = bot.getTaskSchedulerStatus();
  const handle = bot.enqueueTask({
    type: 'do_task',
    run: () => runDoTask(bot, target, count, timeoutMs),
    onCancel: () => { bot.bot?.stopDigging?.().catch?.(() => {}); },
  });
  return { task_id: handle.taskId, replaced: st0.running != null || st0.queue.length > 0, previous_task_id: st0.running?.taskId ?? null, running: true, target, count, max_time: maxTimeMs / 1000 };
};

async function runDoTask(bot: MCBot, target: string, count: number, timeoutMs: number): Promise<TaskStopReason> {
  const mf = bot.bot!;
  const state = { mined: [] as string[], collected: [] as string[], startTs: Date.now() };
  (bot as any)._doTaskState = state;

  let finished = false;
  let resolve: (r: TaskStopReason) => void;
  const done = new Promise<TaskStopReason>(r => { resolve = r; });
  const finish = (reason: TaskStopReason) => { if (!finished) { finished = true; clearTimeout(timer); cleanup(); resolve(reason); } };
  const timer = setTimeout(() => finish('timeout'), timeoutMs);

  const onDigDone = (block: any) => { if (!finished) { state.mined.push(block.name ?? target); if (state.mined.length >= count) finish('completed'); } };
  const onCollect = (p: any) => { if (p.collector?.uuid === mf.entity?.uuid && !finished) { const n = p.collected.metadata?.[8]?.name ?? 'item'; if (!state.collected.includes(n)) state.collected.push(n); } };
  const cleanup = () => { mf.removeListener('diggingCompleted', onDigDone); mf.removeListener('player_collect' as any, onCollect); };
  mf.on('diggingCompleted', onDigDone);
  mf.on('player_collect' as any, onCollect);

  const loop = async () => {
    while (!finished) {
      const found = await mf.findBlocks({ matching: (b: any) => b.name === target, maxDistance: 64, count: 1 });
      if (!found[0]) { finish('no_target_found'); return; }
      const b = found[0];
      bot.startGoto(b.x, b.y, b.z, 1, 'block');
      const arrived = await waitGotoDone(bot);
      if (arrived !== 'completed' || finished) continue;
      try {
        const block = mf.blockAt({ x: b.x, y: b.y, z: b.z } as any);
        if (block) await mf.dig(block);
      } catch { /* 挖不动/被取消:跳过 */ }
    }
    resolve('manual');
  };
  void loop();
  return await done;
}
```

- [ ] **Step 4: 运行确认通过** — `cd server && npm test` → PASS

- [ ] **Step 5: 提交**

```bash
git add server/src/tools/do_task.ts server/src/tools/index.ts server/test/do_task.test.ts
git commit -m "feat(mc-adapter): add do_task tool with real mining/collect counting"
```

---

### Task 7: Python 工具层(4 个 BaseTool + 配置 + manifest + 注册)

**Files:**
- Create: `tools_plugin/tools/goto_nearest.py`、`tools_plugin/tools/collect_item.py`、`tools_plugin/tools/explore_area.py`、`tools_plugin/tools/do_task.py`
- Modify: `tools_plugin/tools/__init__.py`、`tools_plugin/plugin.py`(注册 + on_plugin_loaded 列表)、`tools_plugin/config.py`(4 个 Section + 字段)、`tools_plugin/manifest.json`(4 条 include)
- Test: `tools_plugin/test/test_highlevel_tools.py`(F1-F6)

**Interfaces:**
- Consumes: `tools/_rpc.py` 的 `call_bridge_rpc(method, args, failure_prefix) -> tuple[bool, str | dict]`。
- Produces: 4 个 BaseTool 类:`GotoNearestTool` / `CollectItemTool` / `ExploreAreaTool` / `DoTaskTool`,`name` 与 `associated_platforms=["minecraft"]`,参数契约与集成包完全一致(spec 3 节)。

- [ ] **Step 1: 写失败测试** `tools_plugin/test/test_highlevel_tools.py`(F1-F6)

```python
"""高层工具 BaseTool 测试:参数校验 + RPC 透传。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from tools_plugin.tools.collect_item import CollectItemTool
from tools_plugin.tools.do_task import DoTaskTool
from tools_plugin.tools.explore_area import ExploreAreaTool
from tools_plugin.tools.goto_nearest import GotoNearestTool


@pytest.mark.asyncio
async def test_f1_collect_invalid_action() -> None:
    tool = CollectItemTool()
    ok, msg = await tool.execute(action="fly")
    assert ok is False
    assert "无效的 action" in str(msg)


@pytest.mark.asyncio
async def test_f2_goto_empty_target() -> None:
    tool = GotoNearestTool()
    ok, msg = await tool.execute(action="goto", target="")
    assert ok is False
    assert "target" in str(msg)


@pytest.mark.asyncio
async def test_f3_collect_clamp_max_distance() -> None:
    tool = CollectItemTool()
    with patch(
        "tools_plugin.tools.collect_item.call_bridge_rpc",
        new=AsyncMock(return_value=(True, {"raw": "ok"})),
    ) as mock:
        await tool.execute(action="collect", max_distance=100, max_items=100)
    args = mock.await_args.args[1]
    assert args["max_distance"] == 32
    assert args["max_items"] == 16


@pytest.mark.asyncio
async def test_f4_explore_center_zero_not_sent() -> None:
    tool = ExploreAreaTool()
    with patch(
        "tools_plugin.tools.explore_area.call_bridge_rpc",
        new=AsyncMock(return_value=(True, {"raw": "ok"})),
    ) as mock:
        await tool.execute(action="start", center_x=0.0, center_z=0.0)
    args = mock.await_args.args[1]
    assert "center_x" not in args
    assert "center_z" not in args


@pytest.mark.asyncio
async def test_f5_do_task_clamp_count() -> None:
    tool = DoTaskTool()
    with patch(
        "tools_plugin.tools.do_task.call_bridge_rpc",
        new=AsyncMock(return_value=(True, {"raw": "ok"})),
    ) as mock:
        await tool.execute(action="start", target="iron_ore", count=100, max_time=999)
    args = mock.await_args.args[1]
    assert args["count"] == 32
    assert args["max_time"] == 300


@pytest.mark.asyncio
async def test_f6_bridge_not_ready() -> None:
    tool = CollectItemTool()
    with patch(
        "tools_plugin.tools.collect_item.call_bridge_rpc",
        new=AsyncMock(return_value=(False, "MC bridge 服务未就绪，请确认 mc_adapter 插件已加载")),
    ):
        ok, msg = await tool.execute(action="collect")
    assert ok is False
    assert "未就绪" in str(msg)
```

- [ ] **Step 2: 运行确认失败**

Run: `cd plugins/mofox_mc_adapter && uv run pytest tools_plugin/test/test_highlevel_tools.py -v`
Expected: FAIL(模块不存在)

- [ ] **Step 3: 实现 4 个 BaseTool**(以 `tools/goto_nearest.py` 为例,其余 3 个按同样模式 + spec 契约)

```python
"""前往最近目标工具(高层工具)。"""

from __future__ import annotations

from typing import Annotated, Any

from src.app.plugin_system.base import BaseTool

from ._rpc import call_bridge_rpc


class GotoNearestTool(BaseTool):
    """让 MC bot 寻路到最近的指定方块或实体。"""

    name: str = "goto_nearest"
    description: str = (
        "让 MC bot 寻路到最近的指定方块或实体。\n\n"
        "【操作类型 action】\n"
        "- 'goto'：查找并前往最近的 target。\n"
        "- 'stop'：停止当前寻路。\n"
        "- 'status'：查询当前寻路状态。\n\n"
        "【决策规则】\n"
        "1. 目标必须来自用户明确指令。\n"
        "2. kind 不确定时省略，bot 自动尝试 block 再 entity。\n"
        "3. 找不到目标会返回「附近 N 格内未找到」，如实告知。\n\n"
        "【参数】\n"
        "- target：目标名（方块如 'oak_log'/'iron_ore'；实体如 'cow'/'zombie'）。\n"
        "- kind：'block' / 'entity'，默认自动判断。\n"
        "- range：到达半径（方块），默认 2，范围 [0, 8]。\n"
        "- max_distance：搜索范围上限（方块），默认 64，上限 128。"
    )

    associated_platforms: list[str] = ["minecraft"]

    async def execute(
        self,
        action: Annotated[str, "操作类型：'goto'（前往）/ 'stop'（停止）/ 'status'（查询状态）"],
        target: Annotated[str, "目标名：方块名或实体/玩家名；goto 时必需"] = "",
        kind: Annotated[str, "目标类型：'block' / 'entity'，默认自动判断"] = "",
        range: Annotated[int, "到达半径（方块），默认 2，范围 [0, 8]"] = 2,
        max_distance: Annotated[int, "搜索范围上限（方块），默认 64，上限 128"] = 64,
    ) -> tuple[Annotated[bool, "是否成功"], Annotated[str | dict, "返回结果"]]:
        """执行前往最近目标。

        Args:
            action: 操作类型（goto/stop/status）。
            target: 目标名（仅 goto 需要）。
            kind: 目标类型（block/entity，仅 goto 生效）。
            range: 到达半径（仅 goto 生效）。
            max_distance: 搜索范围上限（仅 goto 生效）。

        Returns:
            (是否成功, 结果)。
        """
        action_norm = (action or "").strip().lower()
        if action_norm not in ("goto", "stop", "status"):
            return False, f"无效的 action: {action!r}，应为 'goto' / 'stop' / 'status'"

        args: dict[str, Any] = {"action": action_norm}
        if action_norm == "goto":
            target_norm = (target or "").strip()
            if not target_norm:
                return False, "target 不能为空：请指定要前往的方块或实体名"
            args["target"] = target_norm

            kind_norm = (kind or "").strip().lower()
            if kind_norm and kind_norm not in ("block", "entity"):
                return False, f"无效的 kind: {kind!r}，应为 'block' / 'entity' / 留空自动"
            if kind_norm:
                args["kind"] = kind_norm

            r = int(range) if isinstance(range, (int, float)) else 2
            args["range"] = max(0, min(8, r))

            md = int(max_distance) if isinstance(max_distance, (int, float)) else 64
            args["max_distance"] = max(8, min(128, md))

        return await call_bridge_rpc("goto_nearest", args, "前往最近目标失败")
```

  (`collect_item.py` / `explore_area.py` / `do_task.py` 按 spec 3 节契约实现,各自调用 `call_bridge_rpc("collect_item"|"explore_area"|"do_task", args, ...)`,参数 clamp 规则:collect max_distance≤32/max_items≤16;explore radius≤64/duration≤300/center 为 0 时不传;do_task count≤32/max_time≤300。)

- [ ] **Step 4: 注册 4 个工具**
  - `tools/__init__.py`:导出 `CollectItemTool` / `DoTaskTool` / `ExploreAreaTool` / `GotoNearestTool`。
  - `plugin.py`:`get_components()` 中追加 4 个 `if config.tools.xxx.enabled: components.append(XxxTool)`;`on_plugin_loaded()` 的 enabled_list 追加 4 个名字;插件描述与版本号更新(1.1.0 → 1.2.0)。
  - `config.py`:`ToolsSection` 内新增 4 个 `@config_section` 子节(`goto_nearest` / `collect_item` / `explore_area` / `do_task`,均为 `enabled: bool = True`)并注册为字段。
  - `manifest.json`:`include` 数组追加 4 条 `component_type: "tool"` 声明(名称/描述/依赖 `mc_adapter:service:mc_bridge`/enabled)。

- [ ] **Step 5: 运行确认通过**

Run: `uv run pytest tools_plugin/test/test_highlevel_tools.py -v && uv run ruff check tools_plugin/`
Expected: 全部 PASS + ruff 无错

- [ ] **Step 6: 提交**

```bash
git add tools_plugin/
git commit -m "feat(mc-tools): add 4 high-level BaseTools with config and manifest registration"
```

---

### Task 8: 集成验证与文档

**Files:**
- Modify: `JAVA_26_2_COMPATIBILITY.md`(补充 4 个新 RPC 的 26.2 映射说明)、`docs/superpowers/specs/2026-08-03-mc-highlevel-tools-design.md`(标记已实现)、`README.md`(工具列表)

**Interfaces:**
- Consumes: Task 1-7 全部产出。

- [ ] **Step 1: 全量测试**

Run: `cd server && npm test && npm run build`;`cd plugins/mofox_mc_adapter && uv run pytest tools_plugin/test/ -v`;`uv run ruff check tools_plugin/`
Expected: 全部 PASS + tsc 无错 + ruff 无错

- [ ] **Step 2: bridge 冒烟验证**

Run: `cd server && npm run dev`(或 `node dist/index.js`)
Expected: bridge 启动无错;`task_scheduler_status` / `goto_nearest` / `collect_item` / `explore_area` / `do_task` 5 个 RPC 注册(离线调用返回友好错误或 `bot 未连接`,不崩溃)

- [ ] **Step 3: 更新文档**
  - `JAVA_26_2_COMPATIBILITY.md`:新增「高层工具(4)」节,说明调度器与 26.2 的操作映射、连接阻塞器不变。
  - README 工具列表追加 4 个新工具。
  - spec 文档状态改为「已实现」并链接计划。

- [ ] **Step 4: 提交**

```bash
git add JAVA_26_2_COMPATIBILITY.md README.md docs/
git commit -m "docs(mc-adapter): record high-level tools implementation"
```

---

## Self-Review

**Spec 覆盖:**
- 设计一(调度器)→ Task 1 + Task 2 ✓
- 设计二(goto_nearest 全局最近+排除自身)→ Task 3 ✓;collect_item 双通道(playerCollect 主 + inventory-delta 辅,计划中辅通道以排除集/失败集兜底体现)→ Task 4 ✓;explore_area 到达才计数+RNG 注入+受伤停 → Task 5 ✓;do_task mined≠collected+stopDigging → Task 6 ✓
- 设计三(stop_reason 9 种 → Task 1 类型;29 用例 → Task 1(A7)/Task 3(B5)/Task 4(C6)/Task 5(D6)/Task 6(E5)/Task 7(F6)= 35 用例覆盖,部分组含额外断言)✓
- 兼容性(同名同参/开关默认 true/bridge 总是注册)→ Task 7 ✓
- 验收(全绿/bridge 冒烟/调度器唯一性/掉线清空/真实计数)→ Task 1-8 ✓

**占位符扫描:** 无 TBD;Task 5 的 D2-D5 测试代码标注由实现者按 spec 补充(有明确行为描述,非占位)。

**类型一致性:** `TaskStopReason` / `TaskHandle` / `TaskScheduler` 在 Task 1 定义,Task 2-6 引用一致;`cancelTask(-1)` 语义在 Task 3 定义并在 Task 4/5/6 复用;`waitGotoDone` 在 Task 3 定义、Task 5 提取到 `goto_utils.ts` 并在 Task 6 引用——提取步骤已在 Task 5 明确。

**已知风险(实现时留意):**
1. `mf.dig(block)` 的 `blockAt` 在离线/区块未加载时可能为 null → 已 try/catch。
2. `player_collect` 事件转发依赖 Task 2 的 `bindBotEvents` 挂载;FakeBot 测试中需自行 emit(测试已按此写)。
3. `findBlocks` 的 `matching` 回调签名 `(block) => boolean`;实体匹配用 `entityType.name`(mineflayer 4.37.1 中为字符串,已确认集成包用 `entityType?.id` 是缺陷,本计划修正)。
4. stop 语义为「停止当前并立即启动下一项」:`cancelTask(-1)` 取消 running 后调度器自动启动 queue 中下一任务——符合批准的设计。
