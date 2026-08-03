import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOOL_HANDLERS } from '../src/tools/index.js';

test('registers all extended operation domains', () => {
  const methods = [
    'advanced_entity_action',
    'communication_action',
    'item_transfer',
    'observation_action',
    'player_action',
    'survival_action',
    'workstation_action',
  ];
  for (const method of methods) {
    assert.equal(typeof TOOL_HANDLERS[method], 'function', `${method} is not registered`);
  }
});