import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stringifyBridgeJson } from '../src/utils.js';

test('serializes protocol bigint values as decimal strings', () => {
  assert.equal(
    stringifyBridgeJson({ time: { bigTime: 12345678901234567890n }, count: 2 }),
    '{"time":{"bigTime":"12345678901234567890"},"count":2}',
  );
});