import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serversToVerify, isOperatorLogin } from './server-binding';

test('first setup: only the candidate server is verified', () => {
  assert.deepEqual(serversToVerify(null, 'http://10.0.0.5:3000'), ['http://10.0.0.5:3000']);
});

test('same server: verified once', () => {
  assert.deepEqual(serversToVerify('http://10.0.0.5:3000', 'http://10.0.0.5:3000'), ['http://10.0.0.5:3000']);
});

test('rebinding: the currently trusted server must accept first, then the new one', () => {
  assert.deepEqual(serversToVerify('http://10.0.0.5:3000', 'http://evil:3000'), ['http://10.0.0.5:3000', 'http://evil:3000']);
});

test('login response must carry a token and an operator role', () => {
  assert.equal(isOperatorLogin({ token: 'abc', user: { role: 'admin' } }), true);
  assert.equal(isOperatorLogin({ token: 'abc', user: { role: 'staff' } }), true);
  assert.equal(isOperatorLogin({}), false);
  assert.equal(isOperatorLogin(null), false);
  assert.equal(isOperatorLogin({ token: '', user: { role: 'admin' } }), false);
  assert.equal(isOperatorLogin({ token: 'abc', user: { role: 'viewer' } }), false);
  assert.equal(isOperatorLogin({ token: 1, user: { role: 'admin' } }), false);
});
