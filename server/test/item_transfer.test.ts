import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot, TransferOptions } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { itemTransferHandler } from '../src/tools/item_transfer.js';

test('moves an exact count between the requested slots', async () => {
  let transferOptions: TransferOptions | null = null;
  const currentWindow = {
    slots: Array.from({ length: 54 }, () => null),
  };
  currentWindow.slots[12] = {
    name: 'stone',
    type: 1,
    metadata: 0,
    count: 32,
    stackSize: 64,
  };

  const mineflayerBot = {
    currentWindow,
    async transfer(options: TransferOptions) {
      transferOptions = options;
    },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  const result = await itemTransferHandler(bot, {
    action: 'move',
    from_slot: 12,
    to_slot: 20,
    count: 7,
  });

  assert.deepEqual(
    transferOptions && {
      itemType: transferOptions.itemType,
      metadata: transferOptions.metadata,
      count: transferOptions.count,
      sourceStart: transferOptions.sourceStart,
      sourceEnd: transferOptions.sourceEnd,
      destStart: transferOptions.destStart,
      destEnd: transferOptions.destEnd,
    },
    {
      itemType: 1,
      metadata: 0,
      count: 7,
      sourceStart: 12,
      sourceEnd: 13,
      destStart: 20,
      destEnd: 21,
    },
  );
  assert.deepEqual(result, {
    action: 'move',
    from_slot: 12,
    to_slot: 20,
    count: 7,
    moved: true,
  });
});