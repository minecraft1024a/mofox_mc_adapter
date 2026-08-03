import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type MCBot from '../src/bot.js';
import { collectItemHandler } from '../src/tools/collect_item.js';

class FakeBot extends EventEmitter {
  entity = { uuid: 'self', position: { x: 0, y: 64, z: 0 } };
  entities: Record<string, any> = {};
  inventory = { slots: [] };
  findBlocks = async () => [];
}

/** 构造 MCBot 替身:bot 本身是 EventEmitter(handler 在其上注册监听,测试在其上触发事件)。 */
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
      // 执行 run:同步注册监听/启动主循环;完成后回写 stopReason(handle 常驻 running 槽供 status 读取)
      void (async () => { const r = await t.run(); handle.stopReason = r; handle.status = 'finished'; })();
      return handle;
    },
    cancelTask: () => {},
    startGoto: () => {},
  });
  Object.assign(bot, overrides);
  return bot as MCBot & { bot: FakeBot };
}

test('C1: playerCollect 本人收集 → collected+1', async () => {
  const bot = makeBot();
  const drop = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  bot.bot.entities['d1'] = drop;
  const res = await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 5, _timeout_ms: 300 });
  assert.equal(res.collecting, true);
  bot.emit('player_collect', { collector: { uuid: 'self' }, collected: drop });
  await new Promise(r => setTimeout(r, 10));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).collected.length, 1);
  assert.equal((st as any).collected[0].item, 'iron_ingot');
});

test('C2: 非本人 collector 忽略', async () => {
  const bot = makeBot();
  const drop = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  bot.bot.entities['d1'] = drop;
  await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 5, _timeout_ms: 300 });
  bot.emit('player_collect', { collector: { uuid: 'other' }, collected: drop });
  await new Promise(r => setTimeout(r, 10));
  const st = await collectItemHandler(bot, { action: 'status' });
  assert.equal((st as any).collected.length, 0);
});

test('C3: 3s 无拾取且 entityGone → failed', async () => {
  const bot = makeBot();
  const drop = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  bot.bot.entities['d1'] = drop;
  await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 5, _timeout_ms: 300 });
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
  await collectItemHandler(bot, { action: 'collect', item: '', max_distance: 8, max_items: 2, _timeout_ms: 300 });
  drops.slice(0, 2).forEach(d => bot.emit('player_collect', { collector: { uuid: 'self' }, collected: d }));
  await new Promise(r => setTimeout(r, 20));
  const st = await collectItemHandler(bot, { action: 'status' });
  // 两次拾取同物品 iron_ingot 聚合为一条记录 count=2(聚合语义,见任务简报裁决)
  assert.equal((st as any).collected.length, 1);
  assert.equal((st as any).collected[0].count, 2);
  assert.equal((st as any).stop_reason, 'completed');
});

test('C5: item 过滤只拾取匹配物品', async () => {
  const bot = makeBot();
  const iron = { uuid: 'd1', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 1 }, metadata: { 8: { name: 'iron_ingot' } } };
  const diamond = { uuid: 'd2', type: 'object', objectType: 'Item', position: { x: 1, y: 64, z: 2 }, metadata: { 8: { name: 'diamond' } } };
  bot.bot.entities = { d1: iron, d2: diamond };
  await collectItemHandler(bot, { action: 'collect', item: 'diamond', max_distance: 8, max_items: 5, _timeout_ms: 300 });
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
