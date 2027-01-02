// Revalidating a file the browser already has answers 304, also for the weak ETag Cloudflare hands out when it
// compresses a response (W/"…"): platform sweep, 2 Jan 2027.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, makeEnv } from './helpers.js';
import { etagMatches } from '../src/http.js';

test('etagMatches: strong, weak, lists and *', () => {
  assert.ok(etagMatches('"abc"', '"abc"'));
  assert.ok(etagMatches('W/"abc"', '"abc"'), 'Cloudflare weakened it');
  assert.ok(etagMatches('"x", W/"abc"', '"abc"'));
  assert.ok(etagMatches('*', '"abc"'));
  assert.ok(!etagMatches('W/"abd"', '"abc"'));
  assert.ok(!etagMatches(null, '"abc"'));
});

test('a file the browser has: 304 for the strong and the weak ETag', async () => {
  const env = await makeEnv();
  const first = await call(env, '/js/core.js');
  assert.equal(first.status, 200);
  const tag = first.res.headers.get('etag');
  assert.ok(tag);
  assert.equal((await call(env, '/js/core.js', { headers: { 'if-none-match': tag } })).status, 304);
  assert.equal((await call(env, '/js/core.js', { headers: { 'if-none-match': `W/${tag}` } })).status, 304);
  assert.equal((await call(env, '/js/core.js', { headers: { 'if-none-match': 'W/"other"' } })).status, 200);
});
