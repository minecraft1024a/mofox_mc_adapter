import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { gotoNearestHandler } from '../src/tools/goto_nearest.js';

function makeBot(overrides: Record<string, unknown> = {}) {
  // 调度器 mock:running 可变状态,enqueueTask 登记但不执行 run(B1 断言 findCalls 只来自预检)
  let runningHandle: { taskId: number; type: string; status: string; stopReason: string } | null = null;
  let nextId = 1;
  const mineflayerBot = {
    entity: { uuid: 'self-uuid', position: { x: 0, y: 64, z: 0 } },
    entities: {},
    findBlocks: async () => [],
    ...overrides,
  } as unknown as Bot;
  return {
    isOnline: () => true,
    bot: mineflayerBot,
    getTaskSchedulerStatus: () => ({ running: runningHandle, queue: [] }),
    enqueueTask: (task: { type: string; run: () => Promise<unknown>; onCancel?: () => void }) => {
      const handle = { taskId: nextId++, type: task.type, status: 'running', stopReason: '' };
      runningHandle = handle;
      return handle;
    },
    cancelTask: () => {},
    startGoto: () => {},
    getGotoState: () => ({ active: true }),
    ...(overrides as { mcbot?: Record<string, unknown> }).mcbot,
  } as unknown as MCBot;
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
  // 脚手架修正:默认 makeBot 无目标,B5 需要第一次 goto 命中(断言不变)
  const bot = makeBot({ findBlocks: async () => [{ x: 1, y: 64, z: 1 }] });
  const first = await gotoNearestHandler(bot, { action: 'goto', target: 'iron_ore' });
  const second = await gotoNearestHandler(bot, { action: 'goto', target: 'cow' });
  assert.equal((first as any).going, true);
  assert.equal((second as any).replaced, true);
  assert.equal((second as any).previous_task_id, (first as any).task_id);
});
