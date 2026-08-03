import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { workstationActionHandler } from '../src/tools/workstation_action.js';

test('uses furnace and villager high-level workstation APIs', async () => {
  const calls: unknown[] = [];
  const currentWindow = {
    type: 'minecraft:furnace',
    title: 'Furnace',
    inventoryStart: 3,
    inventoryEnd: 39,
    slots: Array.from({ length: 39 }, () => null),
    async putInput(type: number, metadata: number, count: number) {
      calls.push({ kind: 'input', type, metadata, count });
    },
  };
  currentWindow.slots[10] = {
    slot: 10,
    type: 1,
    metadata: 0,
    count: 12,
    name: 'raw_iron',
    displayName: 'Raw Iron',
  };
  const mineflayerBot = {
    currentWindow,
    async trade(_window: unknown, index: number, count: number) {
      calls.push({ kind: 'trade', index, count });
    },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  await workstationActionHandler(bot, {
    action: 'furnace_put_input',
    item_slot: 10,
    count: 5,
  });

  Object.assign(currentWindow, {
    type: 'minecraft:villager',
    trades: [{
      inputItem1: { slot: 0, type: 2, metadata: 0, count: 3, name: 'emerald' },
      outputItem: { slot: 2, type: 3, metadata: 0, count: 1, name: 'bread' },
      realPrice: 3,
      maximumNbTradeUses: 12,
      nbTradeUses: 0,
    }],
  });
  await workstationActionHandler(bot, { action: 'trade', index: 0, count: 2 });

  assert.deepEqual(calls, [
    { kind: 'input', type: 1, metadata: 0, count: 5 },
    { kind: 'trade', index: 0, count: 2 },
  ]);
});