import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type { Recipe } from 'prismarine-recipe';
import type MCBot from '../src/bot.js';
import { craftItemHandler } from '../src/tools/craft_item.js';

test('converts requested output count to recipe executions', async () => {
  let craftCount = 0;
  const recipe = {
    requiresTable: false,
    result: { id: 1, count: 4, metadata: 0 },
    delta: [],
  } as unknown as Recipe;
  const mineflayerBot = {
    registry: {
      itemsByName: { stick: { id: 1 } },
      itemsArray: [],
    },
    recipesFor() {
      return [recipe];
    },
    async craft(_recipe: Recipe, count: number) {
      craftCount = count;
    },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  const result = await craftItemHandler(bot, {
    action: 'craft',
    item: 'stick',
    count: 5,
    crafting_table: 'none',
  });

  assert.equal(craftCount, 2);
  assert.deepEqual(result, {
    crafted: true,
    item_id: 1,
    requested_count: 5,
    count: 8,
    recipe_count: 2,
    used_table: false,
  });
});