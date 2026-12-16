import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import { bearer } from './auth.js';
test('bearer parsing rejects malformed credentials', () => {
  assert.equal(bearer(undefined), null);
  assert.equal(bearer('Basic abc'), null);
  assert.equal(bearer('Bearer a b'), null);
  assert.equal(bearer('Bearer valid'), 'valid');
});
test('protected endpoint rejects missing and invalid tokens and accepts verified identity', async () => {
  const server = createServer(createApp('http://localhost:5173', async token => token === 'valid' ? { id: 'user-1' } : null));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/me';
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, {headers:{Authorization:'Bearer invalid'}})).status, 401);
    const response = await fetch(url, {headers:{Authorization:'Bearer valid'}});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {id:'user-1'});
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
