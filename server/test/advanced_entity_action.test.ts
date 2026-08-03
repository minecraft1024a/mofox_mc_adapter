import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import type MCBot from '../src/bot.js';
import { advancedEntityActionHandler } from '../src/tools/advanced_entity_action.js';

test('activates exact entity point and controls mounted vehicle', async () => {
  const calls: unknown[] = [];
  const entity = {
    id: 42,
    name: 'nautilus',
    type: 'mob',
    position: { x: 4, y: 63, z: -2 },
  };
  const mineflayerBot = {
    entities: { 42: entity },
    vehicle: entity,
    async activateEntityAt(_entity: unknown, point: { x: number; y: number; z: number }) {
      calls.push({ kind: 'activate', point: { x: point.x, y: point.y, z: point.z } });
    },
    moveVehicle(left: number, forward: number) {
      calls.push({ kind: 'vehicle', left, forward });
    },
  } as unknown as Bot;
  const bot = {
    isOnline: () => true,
    bot: mineflayerBot,
  } as unknown as MCBot;

  await advancedEntityActionHandler(bot, {
    action: 'activate_at',
    id: 42,
    x: 4.25,
    y: 63.5,
    z: -1.75,
  });
  await advancedEntityActionHandler(bot, {
    action: 'vehicle_move',
    left: -0.5,
    forward: 1,
  });

  assert.deepEqual(calls, [
    { kind: 'activate', point: { x: 4.25, y: 63.5, z: -1.75 } },
    { kind: 'vehicle', left: -0.5, forward: 1 },
  ]);
});