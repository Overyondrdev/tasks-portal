// Staging: the Marketing Requests twin's projects (src/staging.js requestsLinkEnv, reuseDemoProject, tidyRequestProjects).
// Its staging has ONE database for its demo and its end-to-end tests, reseeds the demo with new link ids, and calls in
// over its binding. Its tests' projects must land in the tests' database here, and its reseeds must never pile up
// projects in the demo. Production ignores all of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestsLink } from '../src/index.js';
import { call, fakeD1, makeEnv, OWNER, session } from './helpers.js';
import { SAMPLE_REQUEST } from '../src/staging-roles.js';
import { walkthrough } from '../src/staging-roles.js';

const ST = 'https://staging-tasks.overyondrdev.com';
const APPROVER = 'morgan.manager@overyondr.com';
const KEY = 'stgkey_' + 'r'.repeat(40);

async function stagingEnv() {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = { ...(await crypto.subtle.exportKey('jwk', k.publicKey)), kid: 'stg' };
  const priv = await crypto.subtle.exportKey('jwk', k.privateKey);
  const env = await makeEnv({ STAGING: '1', STAGING_TEST_JWK: JSON.stringify(pub), STAGING_TEST_PRIVATE_JWK: JSON.stringify(priv) });
  env.DB_E2E = fakeD1();
  // The demo: an owner's "Reset the demo" (the sample workspace, with the sample's own request project).
  const r = await call(env, '/__staging/reset-demo', { as: null, base: ST, method: 'POST', headers: { cookie: `yondr_session=${await session(OWNER)}`, origin: ST }, csrf: false });
  assert.equal(r.status, 303);
  // A CI key, and the tests' database with its sample (the tests' own reset).
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(KEY)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  env.DB.sqlite.prepare("INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, 'ci', 'x', 'now')").run(hash);
  assert.equal((await call(env, '/__staging/reset', { as: null, base: ST, method: 'POST', body: {}, headers: { 'x-staging-key': KEY }, csrf: false })).status, 200);
  return env;
}
const link = async (env, path, body, headers = {}) => {
  const pending = [];
  const init = body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers };
  const res = await RequestsLink.fetch(new Request(`https://tasks.overyondrdev.com${path}`, init), env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return { status: res.status, data: await res.json() };
};
const REQ = (link_id, title, extra = {}) => ({
  link_id, request_ref: 'MR-7', title, url: 'https://staging-requests.overyondrdev.com/requests/MR-7', type_id: 'event', type_name: 'Event',
  requester: 'sam.requester@overyondr.com', approver: APPROVER, assignees: ['dana.designer@overyondr.com'], brief: [], files: [], ...extra,
});
const count = (db, sql, ...a) => db.sqlite.prepare(sql).get(...a).n;
const projects = (db) => count(db, 'SELECT COUNT(*) AS n FROM projects');
const named = (db, name) => count(db, 'SELECT COUNT(*) AS n FROM projects WHERE name = ?', name);

test('staging: a demo reseed in Requests (new link ids) reuses its projects; never a second copy', async () => {
  const env = await stagingEnv();
  const before = projects(env.DB);
  const a = await link(env, '/link/requests', REQ('lnk-seed1-partner', 'Partner summit dinner'));
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.equal(projects(env.DB), before + 1);
  // The twin reseeds: the same demo request, a new link id. Same project, now under the new link id.
  const b = await link(env, '/link/requests', REQ('lnk-seed2-partner', 'Partner summit dinner', { request_ref: 'MR-9' }));
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.equal(b.data.project_id, a.data.project_id);
  assert.equal(b.data.created, false);
  assert.equal(projects(env.DB), before + 1);
  assert.equal((await link(env, '/link/requests/lnk-seed2-partner/status')).status, 200);
  assert.equal((await link(env, '/link/requests/lnk-seed1-partner/status')).status, 404);
  assert.equal(env.DB.sqlite.prepare('SELECT request_ref FROM request_links WHERE link_id = ?').get('lnk-seed2-partner').request_ref, 'MR-9');
  // The sample's own request project (same title as the twin's demo request) is taken over, not copied; the
  // walkthrough still finds it.
  const sample = env.DB.sqlite.prepare('SELECT id FROM projects WHERE source_ref = ?').get(SAMPLE_REQUEST.link_id).id;
  const c = await link(env, '/link/requests', REQ('lnk-seed2-ascdbooth', SAMPLE_REQUEST.title));
  assert.equal(c.data.project_id, sample);
  assert.equal(named(env.DB, SAMPLE_REQUEST.title), 1);
  assert.equal(projects(env.DB), before + 1);
  const flows = await walkthrough(env);
  assert.ok(flows.designer.some(([, to]) => to === `/p/${sample}/board`), 'the walkthrough still opens the booth project');
});

test('staging: the Requests twin\'s end-to-end tests (x-staging-scope: e2e) land in the tests\' database, never the demo', async () => {
  const env = await stagingEnv();
  const demo = projects(env.DB);
  const tests = projects(env.DB_E2E);
  const r = await link(env, '/link/requests', REQ('lnk-e2e-rulesdeck1', 'E2E rules deck'), { 'x-staging-scope': 'e2e' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(projects(env.DB), demo, 'the demo is untouched');
  assert.equal(projects(env.DB_E2E), tests + 1);
  assert.equal((await link(env, '/link/requests/lnk-e2e-rulesdeck1/status', null, { 'x-staging-scope': 'e2e' })).status, 200);
  assert.equal((await link(env, '/link/requests/lnk-e2e-rulesdeck1/status')).status, 404, 'not in the demo');
  // Two test requests of one title stay two projects (reuse is for the demo only).
  await link(env, '/link/requests', REQ('lnk-e2e-rulesdeck2', 'E2E rules deck'), { 'x-staging-scope': 'e2e' });
  assert.equal(named(env.DB_E2E, 'E2E rules deck'), 2);
  // The header from the internet (the public app, not the binding) never picks the tests' database.
  const me = await call(env, '/api/me', { as: null, base: ST, headers: { cookie: `yondr_session=${await session(OWNER)}`, 'x-staging-scope': 'e2e' } });
  assert.equal(me.status, 200);
  assert.deepEqual(me.data.workspaces.map((w) => w.id), env.DB.sqlite.prepare('SELECT id FROM workspaces').all().map((w) => w.id));
});

test('staging: after a reseed the twin sends the link ids it has; the rest go, the sample and our own projects stay', async () => {
  const env = await stagingEnv();
  const own = count(env.DB, "SELECT COUNT(*) AS n FROM projects WHERE source IS NULL OR source != 'requests'");
  for (const [id, t] of [['lnk-keep-partner1', 'Partner summit dinner'], ['lnk-old-flyer0001', 'Flyer for back to school night'], ['lnk-old-e2erules1', 'E2E rules deck']]) {
    assert.equal((await link(env, '/link/requests', REQ(id, t))).status, 201);
  }
  const gone = env.DB.sqlite.prepare('SELECT project_id FROM request_links WHERE link_id = ?').get('lnk-old-flyer0001').project_id;
  assert.ok(count(env.DB, 'SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?', gone) > 0);
  const t = await link(env, '/link/staging/requests-demo', { keep: ['lnk-keep-partner1'] });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(t.data.removed, 2);
  assert.equal(named(env.DB, 'Partner summit dinner'), 1);
  assert.equal(named(env.DB, 'Flyer for back to school night'), 0);
  assert.equal(named(env.DB, 'E2E rules deck'), 0);
  assert.equal(named(env.DB, SAMPLE_REQUEST.title), 1, 'the sample\'s request project stays');
  assert.equal(count(env.DB, "SELECT COUNT(*) AS n FROM projects WHERE source IS NULL OR source != 'requests'"), own);
  for (const table of ['tasks', 'sections', 'project_members', 'request_links', 'activity']) {
    assert.equal(count(env.DB, `SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`, gone), 0, `${table} of a removed project`);
  }
  assert.equal(count(env.DB, 'SELECT COUNT(*) AS n FROM task_followers WHERE task_id NOT IN (SELECT id FROM tasks)'), 0);
  assert.equal((await link(env, '/link/staging/requests-demo', { keep: 'x' })).status, 400);
});

test('staging: tidy by an owner (button) or a CI key; leftovers go, the newest of each title stays', async () => {
  const env = await stagingEnv();
  // Leftovers from before the fix: two copies of one demo request, and a test's project in the demo.
  await link(env, '/link/requests', REQ('lnk-old-court0001', 'Courts one-pager refresh'));
  const newest = (await link(env, '/link/requests', REQ('lnk-tst-e2email01', 'E2E email copy abc'))).data.project_id;
  // A copy made the old way (as the twin did before: no reuse), so there are two.
  env.DB.sqlite.prepare("UPDATE projects SET name = 'Courts one-pager refresh' WHERE id = ?").run(newest);
  await link(env, '/link/requests', REQ('lnk-tst-e2email02', 'E2E email copy xyz'));
  assert.equal(named(env.DB, 'Courts one-pager refresh'), 2);
  // Not an owner, or no CI key: refused.
  assert.equal((await call(env, '/__staging/requests-tidy', { as: null, base: ST, method: 'POST', body: {}, csrf: false })).status, 403);
  const staff = await call(env, '/__staging/requests-tidy', { as: null, base: ST, method: 'POST', raw: '', headers: { cookie: `yondr_session=${await session('cy.staff@overyondr.com')}`, origin: ST, 'content-type': 'application/x-www-form-urlencoded' }, csrf: false });
  assert.equal(staff.status, 403);
  // The owner's button.
  const r = await call(env, '/__staging/requests-tidy', { as: null, base: ST, method: 'POST', raw: '', headers: { cookie: `yondr_session=${await session(OWNER)}`, origin: ST, 'content-type': 'application/x-www-form-urlencoded' }, csrf: false });
  assert.equal(r.status, 303);
  assert.match(r.res.headers.get('location'), /tidied=2$/);
  assert.equal(named(env.DB, 'Courts one-pager refresh'), 1);
  assert.equal(env.DB.sqlite.prepare("SELECT id FROM projects WHERE name = 'Courts one-pager refresh'").get().id, newest, 'the newest stays');
  assert.equal(named(env.DB, 'E2E email copy xyz'), 0);
  assert.equal(named(env.DB, SAMPLE_REQUEST.title), 1);
  // A CI key, on the demo (x-staging-scope: demo), with the twin's link ids.
  const ci = await call(env, '/__staging/requests-tidy', { as: null, base: ST, method: 'POST', body: { keep: [] }, headers: { 'x-staging-key': KEY, 'x-staging-scope': 'demo' }, csrf: false });
  assert.equal(ci.status, 200, JSON.stringify(ci.data));
  assert.equal(named(env.DB, 'Courts one-pager refresh'), 0);
  assert.equal(named(env.DB, SAMPLE_REQUEST.title), 1, 'the sample stays');
});

test('production: the scope header is ignored, no reuse, no tidy (404)', async () => {
  const env = await makeEnv();
  env.DB_E2E = fakeD1();
  const { ws } = await (await import('./helpers.js')).world(env);
  assert.equal((await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws } } })).status, 200);
  const a = await link(env, '/link/requests', REQ('lnk-prod-00000001', 'Same title'), { 'x-staging-scope': 'e2e' });
  assert.equal(a.status, 201);
  assert.equal(named(env.DB, 'Same title'), 1, 'in the one database');
  const b = await link(env, '/link/requests', REQ('lnk-prod-00000002', 'Same title'));
  assert.equal(b.status, 201);
  assert.notEqual(b.data.project_id, a.data.project_id, 'a new request is a new project');
  assert.equal((await link(env, '/link/staging/requests-demo', { keep: [] })).status, 404);
  assert.equal(named(env.DB, 'Same title'), 2);
  assert.equal((await call(env, '/__staging/requests-tidy', { as: OWNER, method: 'POST', body: {} })).status, 404);
});
