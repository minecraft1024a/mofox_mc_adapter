import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { breakBlockHandler } from '../src/tools/break_block.js';

test('serializes concurrent dig requests for the same bot', async () => {
  let activeReject: ((error: Error) => void) | null = null;
  const completedY: number[] = [];

  const mineflayerBot = {
    blockAt(position: { x: number; y: number; z: number }) {
      return {
        position,
        name: 'oak_log',
        displayName: 'Oak Log',
      };
    },
    async dig(block: { position: { y: number } }) {
      activeReject?.(new Error('Digging aborted'));
      await new Promise<void>((resolve, reject) => {
        activeReject = reject;
        setImmediate(() => {
          if (activeReject === reject) {
            activeReject = null;
            completedY.push(block.position.y);
            resolve();
          }
        });
      });
    },
  } as unknown as Bot;

  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  const results = await Promise.all([
    breakBlockHandler(bot, { action: 'dig', x: -204, y: 84, z: 6 }),
    breakBlockHandler(bot, { action: 'dig', x: -204, y: 85, z: 6 }),
  ]);

  assert.deepEqual(completedY, [84, 85]);
  assert.deepEqual(
    results.map((result) => (result as { broken: boolean }).broken),
    [true, true],
  );
});