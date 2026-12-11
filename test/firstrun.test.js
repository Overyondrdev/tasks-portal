// Production first run (src/firstrun.js): the first app owner gets the configured workspace and the Requests settings,
// exactly once; never for anyone else, never on staging, never without FIRST_RUN_WORKSPACE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, call, makeEnv, OWNER, STAFF } from './helpers.js';

test('first run: the owner gets one Marketing workspace and the Requests settings, once', async () => {
  const env = await makeEnv({ FIRST_RUN_WORKSPACE: 'Marketing' });
  const staff = await call(env, '/api/me', { as: STAFF });
  assert.equal(staff.status, 200);
  assert.deepEqual(staff.data.workspaces, []);
  const a = await call(env, '/api/me', { as: OWNER });
  assert.equal(a.data.workspaces.length, 1);
  assert.equal(a.data.workspaces[0].name, 'Marketing');
  assert.equal(a.data.workspaces[0].role, 'owner');
  const b = await call(env, '/api/me', { as: OWNER });
  assert.equal(b.data.workspaces.length, 1, 'second visit creates nothing');
  const s = await call(env, '/api/integrations/settings', { as: OWNER });
  assert.equal(s.status, 200);
  assert.equal(s.data.requests.workspace_id, a.data.workspaces[0].id);
  assert.deepEqual(s.data.requests.templates, { '*': 'campaign' });
  // Once claimed, archiving or renaming never brings it back.
  const t = await call(env, `/api/workspaces/${a.data.workspaces[0].id}`, { method: 'PATCH', as: OWNER, body: { name: 'Marketing team' } });
  assert.equal(t.status, 200);
  assert.equal((await call(env, '/api/me', { as: OWNER })).data.workspaces.length, 1);
});

test('first run: not for admins, not when a workspace exists, not on staging, not without the var', async () => {
  const env = await makeEnv({ FIRST_RUN_WORKSPACE: 'Marketing' });
  await call(env, '/api/ops/roles', { as: OWNER }); // schema
  const ws = await call(env, '/api/workspaces', { method: 'POST', as: STAFF, body: { name: 'Existing' } });
  assert.equal(ws.status, 201);
  const me = await call(env, '/api/me', { as: OWNER });
  assert.deepEqual(me.data.workspaces.map((w) => w.name), ['Existing']);

  const plain = await makeEnv();
  assert.deepEqual((await call(plain, '/api/me', { as: OWNER })).data.workspaces, []);

  const staging = await makeEnv({ FIRST_RUN_WORKSPACE: 'Marketing', STAGING: '1' });
  assert.deepEqual((await call(staging, '/api/me', { as: OWNER })).data.workspaces, []);

  const adminOnly = await makeEnv({ FIRST_RUN_WORKSPACE: 'Marketing', OWNER_EMAILS: '' });
  assert.deepEqual((await call(adminOnly, '/api/me', { as: ADMIN })).data.workspaces, []);
});
