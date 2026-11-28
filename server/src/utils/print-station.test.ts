import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrintStation } from './print-station.js';

test('absent → undefined', () => {
  for (const v of [undefined, null, '']) assert.equal(parsePrintStation(v), undefined);
});
test('normalizes', () => {
  assert.equal(parsePrintStation('  PC-1 '), 'pc-1');
  assert.equal(parsePrintStation('quay_2'), 'quay_2');
});
test('invalid → null', () => {
  for (const v of ['a b', 'x'.repeat(33), 'máy', 'a/b', 5, {}, []]) assert.equal(parsePrintStation(v), null);
});
