/** bot.ts 'end' 事件 → TaskScheduler.disconnect() 的行为验证。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import MCBot from '../src/bot.js';
import type { BridgeConfig } from '../src/types.js';

const cfg: BridgeConfig = {
  minecraft: {
    host: 'localhost', port: 25565, username: 'tester',
    auth: 'offline', version: false, hideErrors: true, world_path: '',
  },
  bridge: { host: 'localhost', port: 6195, secret: 'test', path: '' },
  reconnect: { enabled: false, interval: 5000, max_attempts: 0 },
};

test('end 事件:先 disconnect 取消全部任务(触发 onCancel),再置空 bot', async () => {
  const bot = new MCBot(cfg);
  let cancelCalled = false;
  let cancelReason = '';
  // 模拟运行中的长任务:run 永不返回,onCancel 记录调用(真实 handler 的 onCancel 会
  // 调用 state.finish 结束主循环,这里用 flag 验证 disconnect 确实触达了 onCancel)
  const handle = bot.enqueueTask({
    type: 'probe_task',
    run: () => new Promise<never>(() => {}),
    onCancel: () => { cancelCalled = true; cancelReason = handle.stopReason; },
  });
  assert.equal(bot.getTaskSchedulerStatus().running?.taskId, handle.taskId);

  // 通过 fake mineflayer bot 触发真实 'end' handler:bindBotEvents 注册阶段只调用
  // bot.on(),handler 在事件触发时才执行,因此 EventEmitter 即可充当 mineflayer bot
  const fakeMf = new EventEmitter();
  (bot as unknown as { bindBotEvents: (mf: EventEmitter) => void }).bindBotEvents(fakeMf);
  fakeMf.emit('end');

  assert.equal(cancelCalled, true, 'end 应触发 running 任务的 onCancel');
  assert.equal(cancelReason, 'bot_disconnected', 'onCancel 时任务 stopReason 应为 bot_disconnected');
  assert.equal(handle.status, 'finished');
  assert.equal(handle.stopReason, 'bot_disconnected');
  const st = bot.getTaskSchedulerStatus();
  assert.equal(st.running, null, 'end 后 running 应清空');
  assert.deepEqual(st.queue, [], 'end 后队列应清空');
});
