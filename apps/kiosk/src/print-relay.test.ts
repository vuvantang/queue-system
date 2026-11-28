import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStation, stationFromHostname, RelayFilter } from './print-relay';

test('normalizeStation', () => {
  assert.equal(normalizeStation(' PC-1 '), 'pc-1');
  assert.equal(normalizeStation(''), null);
  assert.equal(normalizeStation('a b'), null);
});

test('stationFromHostname', () => {
  assert.equal(stationFromHostname('DESKTOP-AB12.local'), 'desktop-ab12-local');
  assert.equal(stationFromHostname(''), 'kiosk');
  assert.equal(stationFromHostname('x'.repeat(50)).length, 32);
});

test('RelayFilter', () => {
  const f = new RelayFilter();
  const e = { ticket: { id: 7 }, print_station: 'pc-1' };
  assert.equal(f.accept(e, 'pc-1', false), false);
  assert.equal(f.accept(e, 'pc-2', true), false);
  assert.equal(f.accept(e, null, true), false);
  assert.equal(f.accept(e, 'pc-1', true), true);
  assert.equal(f.accept(e, 'pc-1', true), false); // duplicate
  assert.equal(f.accept({ ticket: { id: 8 }, print_station: 'PC-1' }, 'pc-1', true), true);
});
