import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot, TransferOptions } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { containerActionHandler } from '../src/tools/container_action.js';

test('puts and takes exact counts in the correct window direction', async () => {
  const calls: TransferOptions[] = [];
  const currentWindow = {
    inventoryStart: 27,
    inventoryEnd: 54,
    slots: Array.from({ length: 54 }, () => null),
  };
  currentWindow.slots[30] = {
    name: 'stone',
    type: 1,
    metadata: 0,
    count: 64,
  };
  currentWindow.slots[31] = {
    name: 'stone',
    type: 1,
    metadata: 0,
    count: 64,
  };
  currentWindow.slots[5] = {
    name: 'oak_log',
    type: 2,
    metadata: 0,
    count: 12,
  };
  const mineflayerBot = {
    currentWindow,
    async transfer(options: TransferOptions) {
      calls.push(options);
    },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  await containerActionHandler(bot, {
    action: 'put',
    from_slot: 30,
    count: 7,
  });
  await containerActionHandler(bot, {
    action: 'take',
    from_slot: 5,
    count: 3,
  });
  await containerActionHandler(bot, {
    action: 'put',
    item: 'stone',
    count: 128,
  });

  assert.deepEqual(calls.map(options => ({
    count: options.count,
    sourceStart: options.sourceStart,
    sourceEnd: options.sourceEnd,
    destStart: options.destStart,
    destEnd: options.destEnd,
  })), [
    { count: 7, sourceStart: 30, sourceEnd: 31, destStart: 0, destEnd: 27 },
    { count: 3, sourceStart: 5, sourceEnd: 6, destStart: 27, destEnd: 54 },
    { count: 128, sourceStart: 27, sourceEnd: 54, destStart: 0, destEnd: 27 },
  ]);

  await assert.rejects(
    containerActionHandler(bot, { action: 'put', item: 'stone', count: 129 }),
    /数量不足，需要 129，只有 128/,
  );
});