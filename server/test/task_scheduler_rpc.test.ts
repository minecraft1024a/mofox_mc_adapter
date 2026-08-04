import assert from 'node:assert/strict';
import { test } from 'node:test';
import type MCBot from '../src/bot.js';
import { taskSchedulerStatusHandler } from '../src/tools/task_scheduler_rpc.js';
import { TOOL_HANDLERS } from '../src/tools/index.js';

// 调度器状态 RPC 只用于 Python 端诊断，不暴露给 LLM。
// 采用 fake object + as unknown as MCBot 模式（同 survival_action.test.ts），
// 不 mock 整个 MCBot 类。
test('调度器状态 RPC 返回 running/queue 快照', async () => {
  let running: { taskId: number; type: string; status: string; stopReason: string } | null = null;
  const bot = {
    isOnline: () => true,
    getTaskSchedulerStatus: () => ({ running, queue: [] }),
  } as unknown as MCBot;
  running = { taskId: 1, type: 'goto_nearest', status: 'running', stopReason: '' };
  const res = await taskSchedulerStatusHandler(bot, {});
  assert.equal(res.running?.task_id, 1);
  assert.equal(res.running?.type, 'goto_nearest');
  assert.equal(res.running?.status, 'running');
  assert.deepEqual(res.queue, []);
});

test('调度器状态 RPC 在 bot 未连接时抛错', async () => {
  const bot = {
    isOnline: () => false,
  } as unknown as MCBot;
  await assert.rejects(taskSchedulerStatusHandler(bot, {}), /bot 未连接/);
});

test('task_scheduler_status 已注册进 TOOL_HANDLERS', () => {
  assert.equal(typeof TOOL_HANDLERS['task_scheduler_status'], 'function');
});
