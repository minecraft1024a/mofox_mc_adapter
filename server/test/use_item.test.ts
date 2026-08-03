import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { useItemHandler } from '../src/tools/use_item.js';

test('charges and releases a held item after the requested duration', async () => {
  const calls: string[] = [];
  const mineflayerBot = {
    heldItem: { name: 'spear', displayName: 'Spear', count: 1, slot: 36 },
    activateItem() { calls.push('activate'); },
    deactivateItem() { calls.push('release'); },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  const result = await useItemHandler(bot, { action: 'use', hold_ms: 1 });

  assert.deepEqual(calls, ['activate', 'release']);
  assert.equal((result as { released: boolean }).released, true);
});