import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type MCBot from '../src/bot.js';
import { doTaskHandler } from '../src/tools/do_task.js';

class FakeBot extends EventEmitter {
  entity = { uuid: 'self', position: { x: 0, y: 64, z: 0 } };
  entities: Record<string, any> = {};
  findBlocks = async () => [{ x: 1, y: 64, z: 1 }]; // 默认有目标(E5 覆盖为空)
  blockAt = () => null; // 跳过真实 dig
  dig = async () => true; // 防御性补齐
}

/** 构造 MCBot 替身:emit 双向转发(先本 bot 监听,再转发 fb),使 E 测试的
 *  bot.emit('diggingCompleted', ...) 能到达注册在 mf 上的监听;player_collect 注册在 bot 上。
 *  findBlocks 覆盖走 fb 同实例替换(不换 bot.bot),保证 emit 转发始终指向同一 fb。 */
function makeBot(overrides: Record<string, unknown> = {}) {
  const fb = new FakeBot();
  let running: any = null;
  const bot = new EventEmitter() as unknown as MCBot & { bot: FakeBot };
  Object.assign(bot, {
    bot: fb,
    isOnline: () => true,
    getTaskSchedulerStatus: () => ({ running: running ? { ...running } : null, queue: [] }),
    enqueueTask: (t: any) => {
      fb._task = t;
      const handle = { taskId: 1, type: t.type, status: 'running', stopReason: '' as any };
      running = handle;
      void (async () => { const r = await t.run(); handle.stopReason = r; handle.status = 'finished'; })();
      return handle;
    },
    cancelTask: () => {},
    startGoto: () => {},
    getGotoState: () => ({ active: false, lastStopReason: 'goal_reached' }), // waitGotoDone 轮询可结算
  });
  // emit 双向转发:先本 bot 监听,再转发 fb
  const origEmit = bot.emit.bind(bot);
  (bot as any).emit = (evt: string, ...args: unknown[]) => { origEmit(evt, ...args); return (fb as any).emit(evt, ...args); };
  Object.assign(bot, overrides);
  // findBlocks 覆盖:直接替换同一 fb 的方法(与 emit 转发保持同一实例)
  if (overrides.findBlocks) (fb as any).findBlocks = overrides.findBlocks;
  return bot as MCBot & { bot: FakeBot };
}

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
  // 覆盖 findBlocks 为空:与 makeBot 内部同一 fb 实例,emit 转发不失效
  const bot = makeBot({ findBlocks: async () => [] });
  await doTaskHandler(bot, { action: 'start', target: 'diamond_ore', count: 1, max_time: 60, _timeout_ms: 500 });
  await new Promise(r => setTimeout(r, 30));
  const st = await doTaskHandler(bot, { action: 'status' });
  assert.equal((st as any).stop_reason, 'no_target_found');
});
