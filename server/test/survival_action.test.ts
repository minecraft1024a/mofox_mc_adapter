import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { survivalActionHandler } from '../src/tools/survival_action.js';

test('stops fishing by retracting the line without starting another task', async () => {
  let fishCalls = 0;
  let activateItemCalls = 0;
  let rejectFish: ((error: Error) => void) | null = null;
  const mineflayerBot = {
    health: 20,
    food: 20,
    heldItem: {
      name: 'fishing_rod',
      displayName: 'Fishing Rod',
      count: 1,
      slot: 36,
    },
    inventory: { slots: [] },
    fish() {
      fishCalls += 1;
      return new Promise<void>((_resolve, reject) => {
        rejectFish = reject;
      });
    },
    activateItem() {
      activateItemCalls += 1;
      rejectFish?.(new Error('Fishing cancelled'));
    },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  await survivalActionHandler(bot, { action: 'fish_start', timeout_ms: 5000 });
  const stopped = await survivalActionHandler(bot, { action: 'fish_stop' });
  await new Promise<void>(resolve => setImmediate(resolve));
  const status = await survivalActionHandler(bot, { action: 'fish_status' });

  assert.equal(fishCalls, 1);
  assert.equal(activateItemCalls, 1);
  assert.deepEqual(stopped, {
    action: 'fish_stop',
    fishing: false,
    outcome: 'cancelled',
    caught: undefined,
  });
  assert.equal((status as { outcome: string }).outcome, 'cancelled');
});