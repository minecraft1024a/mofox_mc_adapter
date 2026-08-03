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
  // 修正脚手架:b 需保持 running 以供断言;run 推入 order 后挂起(与 A2 的 t1 同款写法)
  const t2 = s.enqueue({ type: 'b', run: async () => { order.push('b'); return new Promise<TaskStopReason>(() => {}); } });
  // 等待 t1 完成、t2 启动
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(order, ['a', 'b']);
  assert.equal(t2.status, 'running');
});

test('A4: cancel(running) 停止当前并启动下一个', async () => {
  const s = new TaskScheduler();
  const t1 = s.enqueue({ type: 'a', run: () => new Promise<TaskStopReason>(() => {}) });
  // 修正脚手架:b 需保持 running 以供断言(原为立即完成的 ok)
  const t2 = s.enqueue({ type: 'b', run: () => new Promise<TaskStopReason>(() => {}) });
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
