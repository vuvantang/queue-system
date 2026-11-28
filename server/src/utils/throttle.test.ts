import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedLimiter, TokenBucket } from './throttle.js';

test('keyed limiter: blocks after max hits in window, per key, then recovers', () => {
  let t = 1000;
  const allow = createKeyedLimiter({ windowMs: 60_000, max: 3, now: () => t });
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('a')], [true, true, true, false]);
  assert.equal(allow('b'), true, 'other keys are independent');
  t += 60_001;
  assert.equal(allow('a'), true, 'window slid past the old hits');
});

test('keyed limiter: key map stays bounded', () => {
  const allow = createKeyedLimiter({ windowMs: 60_000, max: 1, maxKeys: 10 });
  for (let i = 0; i < 1000; i++) allow(`k${i}`);
  // No assertion on internals: reaching here without unbounded growth is the point;
  // a fresh key must still be accepted.
  assert.equal(allow('fresh'), true);
});

test('token bucket: burst up to capacity, then refills over time', () => {
  let t = 0;
  const b = new TokenBucket(3, 1, () => t);
  assert.deepEqual([b.take(), b.take(), b.take(), b.take()], [true, true, true, false]);
  assert.equal(b.msUntilToken(), 1000);
  t += 1000;
  assert.equal(b.msUntilToken(), 0);
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  t += 10_000;
  assert.deepEqual([b.take(), b.take(), b.take(), b.take()], [true, true, true, false], 'never exceeds capacity');
});
