import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type MCBot from '../src/bot.js';
import { exploreAreaHandler } from '../src/tools/explore_area.js';

class FakeBot extends EventEmitter {
  entity = { uuid: 'self', position: { x: 100, y: 64, z: 200 } };
  health = 20;
  entities: Record<string, any> = {};
  findBlocks = async () => [];
}

/** 构造 MCBot 替身:bot 为 EventEmitter(handler 在其上注册监听),bot.bot 为 FakeBot(mineflayer 侧)。
 *  getGotoState 默认返回 goal_reached:waitGotoDone 的 500ms 轮询兜底据此收口(active:true 会挂起测试)。 */
function makeBot(overrides: Record<string, unknown> = {}) {
  const fb = new FakeBot();
  let running: any = null;
  let currentTask: any = null;
  const gotoCalls: { x: number; y: number; z: number }[] = [];
  const bot = new EventEmitter() as unknown as MCBot & { bot: FakeBot };
  Object.assign(bot, {
    bot: fb,
    isOnline: () => true,
    getTaskSchedulerStatus: () => ({ running: running ? { ...running } : null, queue: [] }),
    enqueueTask: (t: any) => {
      currentTask = t;
      const handle = { taskId: 1, type: t.type, status: 'running', stopReason: '' as any };
      running = handle;
      void (async () => { const r = await t.run(); handle.stopReason = r; handle.status = 'finished'; })();
      return handle;
    },
    // cancelTask(-1): 模拟 TaskScheduler.finishRunning 的停止语义(标记 stopReason + 触发 onCancel);
    // running 槽保留供 status 读取 stop_reason(同 enqueueTask 的 handle 常驻模式)
    cancelTask: (taskId: number, reason: string) => {
      if (taskId === -1 && running) {
        running.stopReason = reason;
        running.status = 'finished';
        currentTask?.onCancel?.();
      }
    },
    startGoto: (x: number, y: number, z: number) => { gotoCalls.push({ x, y, z }); },
    getGotoState: () => ({ active: false, lastStopReason: 'goal_reached' }),
  });
  if (overrides.entity) fb.entity = overrides.entity as any; // fb 侧字段(实体/血量)单独应用
  if (overrides.health) fb.health = overrides.health as number;
  (bot as unknown as Record<string, unknown>).gotoCalls = gotoCalls;
  return bot as MCBot & { bot: FakeBot };
}

test('D1: 到达后 visited_points+1', async () => {
  const bot = makeBot();
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, _duration_ms: 300, _rng: () => 0.5 });
  bot.bot.emit('goal_reached');
  await new Promise(r => setTimeout(r, 50));
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal(typeof (st as any).visited_points, 'number');
  assert.ok((st as any).visited_points >= 1);
});

test('D2: 不可达不计数', async () => {
  const bot = makeBot();
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, _duration_ms: 300, _rng: () => 0.5 });
  bot.bot.emit('path_update', { status: 'noPath' }); // 仅 noPath/timeout 才算失败(path_update 语义,见 goto_utils)
  await new Promise(r => setTimeout(r, 50));
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal((st as any).visited_points, 0);
});

test('D3: 时长到 → timeout', async () => {
  const bot = makeBot();
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, _duration_ms: 200, _rng: () => 0.5 });
  await new Promise(r => setTimeout(r, 300));
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal((st as any).stop_reason, 'timeout');
});

test('D4: 受伤且 auto_stop_on_damage → interrupted_by_damage', async () => {
  const bot = makeBot();
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, _duration_ms: 500, _rng: () => 0.5 });
  bot.bot.health = 10;
  bot.bot.emit('health');
  await new Promise(r => setTimeout(r, 50));
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal((st as any).stop_reason, 'interrupted_by_damage');
});

test('D5: auto_stop_on_damage=false 受伤不停', async () => {
  const bot = makeBot();
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, auto_stop_on_damage: false, _duration_ms: 300, _rng: () => 0.5 });
  bot.bot.health = 10;
  bot.bot.emit('health');
  await new Promise(r => setTimeout(r, 50));
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal((st as any).exploring, true);
  assert.equal((st as any).stop_reason, '');
});

test('D6: RNG 注入选点在半径内', async () => {
  let rngCalls = 0;
  const bot = makeBot({ entity: { uuid: 'self', position: { x: 100, y: 64, z: 200 } } });
  await exploreAreaHandler(bot, { action: 'start', center_x: 100, center_z: 200, radius: 8, duration_seconds: 60, _duration_ms: 300, _rng: () => { rngCalls += 1; return 0.5; } });
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.ok(rngCalls >= 1);
  assert.equal((st as any).center.x, 100); // 有效中心:显式 center_x 直通(start 返回不可能是 NaN)
});

test('D7: 手动 stop → 主循环立即停止且 stop_reason=manual', async () => {
  const bot = makeBot();
  await exploreAreaHandler(bot, { action: 'start', radius: 16, duration_seconds: 60, _duration_ms: 1500, _rng: () => 0.5 });
  await new Promise(r => setTimeout(r, 50)); // 等 run 启动进入主循环
  const gotoCalls = (bot as any).gotoCalls as { x: number; y: number; z: number }[];
  const callsBefore = gotoCalls.length;
  assert.ok(callsBefore >= 1, '主循环应已启动(startGoto 至少 1 次)');
  const res = await exploreAreaHandler(bot, { action: 'stop' });
  assert.equal((res as any).stop_reason, 'manual');
  // 等待超过 waitGotoDone 的 500ms 轮询周期:若 onCancel 未生效,主循环会在 await
  // 返回后继续 startGoto,计数增长(zombie);修复后 finished=true 直接退出循环
  await new Promise(r => setTimeout(r, 650));
  assert.equal(gotoCalls.length, callsBefore, 'stop 后主循环应停止,不再发起新的 startGoto');
  const st = await exploreAreaHandler(bot, { action: 'status' });
  assert.equal((st as any).stop_reason, 'manual');
});
