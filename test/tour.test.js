// The tour (handbook 13 "Tours"): GET/POST /api/tour by login, the version only goes up, done sets completed_at, CSRF
// on POST, bad input refused, signed out 401; the kit's tour and icon files are served. Fictional people only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, call, makeEnv, STAFF } from './helpers.js';

test('tour progress: by login, only goes up, done; CSRF; bad input; signed out', async () => {
  const env = await makeEnv();
  let r = await call(env, '/api/tour?tour=tasks');
  assert.deepEqual(r.data, { tour: 'tasks', seen_version: null, completed_at: null });
  assert.equal((await call(env, '/api/tour', { method: 'POST', body: { tour: 'tasks', seen_version: 2 } })).status, 200);
  assert.equal((await call(env, '/api/tour', { method: 'POST', body: { tour: 'tasks', seen_version: 1, done: true } })).status, 200);
  r = await call(env, '/api/tour?tour=tasks');
  assert.equal(r.data.seen_version, 2);
  assert.ok(r.data.completed_at);
  assert.equal((await call(env, '/api/tour?tour=tasks', { as: ADMIN })).data.seen_version, null);
  assert.equal((await call(env, '/api/tour', { method: 'POST', csrf: false, body: { tour: 'tasks', seen_version: 1 } })).status, 403);
  assert.equal((await call(env, '/api/tour', { method: 'POST', body: { tour: 'Tasks!', seen_version: 1 } })).status, 400);
  assert.equal((await call(env, '/api/tour?tour=tasks', { as: null })).status, 401);
});

test('the kit tour and icon files are served signed in', async () => {
  const env = await makeEnv();
  for (const f of ['/yondr-tour.js', '/yondr-tour.css', '/yondr-icons.js', '/yondr-icons.css']) assert.equal((await call(env, `${f}?v=x`, { as: STAFF })).status, 200, f);
});
