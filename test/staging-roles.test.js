// The staging role bar, walkthrough and demo (src/staging-roles.js, src/staging.js, src/sample.js): owners only, a 2-hour
// test session for a fictional person per role, Back to me, Reset the demo; and production answers 404 for all of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, call, makeEnv, OWNER, session, STAFF } from './helpers.js';
import { TEST_PEOPLE } from '../src/test-people.js';
import { ROLE_PEOPLE, SAMPLE_ASSET, SAMPLE_REQUEST } from '../src/staging-roles.js';

const ST = 'https://staging-tasks.overyondrdev.com';
const PATHS = ['/__staging/rolebar.js', '/__staging/roles.json', '/__staging/flows', '/__staging/act', '/__staging/go', '/__staging/reset-demo'];

async function stagingEnv() {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = { ...(await crypto.subtle.exportKey('jwk', k.publicKey)), kid: 'stg' };
  const priv = await crypto.subtle.exportKey('jwk', k.privateKey);
  return makeEnv({ STAGING: '1', STAGING_TEST_JWK: JSON.stringify(pub), STAGING_TEST_PRIVATE_JWK: JSON.stringify(priv) });
}
/** A request with the real session of `real` (or none) plus extra cookies, through the Worker. */
async function as(env, path, { real = null, cookies = '', method = 'GET', body, headers = {}, form, csrf = true } = {}) {
  const c = [real ? `yondr_session=${await session(real)}` : '', cookies].filter(Boolean).join('; ');
  const h = { ...headers, ...(c ? { cookie: c } : {}) };
  if (form) return call(env, path, { as: null, base: ST, method, raw: new URLSearchParams(form).toString(), headers: { ...h, 'content-type': 'application/x-www-form-urlencoded', origin: ST }, csrf: false });
  return call(env, path, { as: null, base: ST, method, body, headers: { ...(method !== 'GET' ? { origin: ST } : {}), ...h }, csrf: csrf && method !== 'GET' });
}
const testCookie = (res) => (/yondr_test_session=([^;]*)/.exec(res.headers.get('set-cookie') || '') || [])[1];

test('production: every role bar and walkthrough path is a plain 404, for owners too; the app has no role bar', async () => {
  const env = await makeEnv();
  for (const p of PATHS) {
    for (const method of ['GET', 'POST']) {
      const r = await call(env, p, { as: OWNER, method, body: method === 'POST' ? { role: 'lead' } : undefined });
      assert.equal(r.status, 404, `${method} ${p}`);
    }
    assert.equal((await call(env, p, { as: null })).status, 404, `signed out ${p}`);
  }
  assert.equal((await call(env, '/__staging/test-login', { as: null, method: 'POST', body: { as_owner: true } })).status, 404);
  const page = await call(env, '/my', { as: OWNER });
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /rolebar|__staging|stg-ribbon/);
  assert.match(page.text, /https:\/\/feedback\.overyondrdev\.com\/widget\.js/, 'the live feedback tool');
  assert.doesNotMatch(page.res.headers.get('cache-control') || '', /no-transform/, 'production pages unchanged');
});

test('staging pages: the staging feedback tool, and no-transform (no Web Analytics beacon for the CSP to block)', async () => {
  const env = await stagingEnv();
  const page = await as(env, '/my', { real: OWNER });
  assert.equal(page.status, 200);
  assert.match(page.text, /https:\/\/staging-feedback\.overyondrdev\.com\/widget\.js/);
  assert.doesNotMatch(page.text, /https:\/\/feedback\.overyondrdev\.com\/widget\.js/);
  assert.match(page.res.headers.get('cache-control'), /no-transform/);
});

test('staging role bar: owners only; a role is a 2-hour test session; Back to me; CSRF', async () => {
  const env = await stagingEnv();
  // Staff (not an owner) see no bar and can't switch.
  assert.deepEqual((await as(env, '/__staging/roles.json', { real: STAFF })).data, { owner: false });
  assert.equal((await as(env, '/__staging/act', { real: STAFF, method: 'POST', body: { role: 'lead' } })).status, 403);
  // The owner sees the five roles.
  const roles = (await as(env, '/__staging/roles.json', { real: OWNER })).data;
  assert.equal(roles.owner, true);
  assert.equal(roles.me, OWNER);
  assert.equal(roles.acting, null);
  assert.deepEqual(roles.roles.map((r) => r.id), ['lead', 'designer', 'copywriter', 'requester', 'manager']);
  // Without the CSRF header or from another origin: refused.
  assert.equal((await as(env, '/__staging/act', { real: OWNER, method: 'POST', body: { role: 'lead' }, csrf: false })).status, 403);
  assert.equal((await as(env, '/__staging/act', { real: OWNER, method: 'POST', body: { role: 'lead' }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await as(env, '/__staging/act', { real: OWNER, method: 'POST', body: { role: 'nobody' } })).status, 400);
  // Switch to the Designer: the whole app is Dana now, for 2 hours.
  const act = await as(env, '/__staging/act', { real: OWNER, method: 'POST', body: { role: 'designer' } });
  assert.equal(act.status, 200);
  assert.match(act.res.headers.get('set-cookie'), /Max-Age=7200/);
  const tok = testCookie(act.res);
  assert.ok(tok);
  const me = await as(env, '/api/me', { real: OWNER, cookies: `yondr_test_session=${tok}` });
  assert.equal(me.data.email, ROLE_PEOPLE.designer.email);
  assert.equal((await as(env, '/__staging/roles.json', { real: OWNER, cookies: `yondr_test_session=${tok}` })).data.acting, ROLE_PEOPLE.designer.email);
  // Acting as Dana alone (no real owner session) gives no bar and no switching.
  assert.equal((await as(env, '/__staging/roles.json', { cookies: `yondr_test_session=${tok}` })).data.owner, false);
  assert.equal((await as(env, '/__staging/act', { cookies: `yondr_test_session=${tok}`, method: 'POST', body: { role: 'manager' } })).status, 403);
  // Back to me clears the test session.
  const back = await as(env, '/__staging/act', { real: OWNER, cookies: `yondr_test_session=${tok}`, method: 'POST', body: { role: 'me' } });
  assert.equal(back.status, 200);
  assert.match(back.res.headers.get('set-cookie'), /yondr_test_session=;.*Max-Age=0/);
  // The walkthrough's form version goes to the step's screen (same-site paths only).
  const go = await as(env, '/__staging/go', { real: OWNER, method: 'POST', form: { role: 'manager', to: '/portfolio' } });
  assert.equal(go.status, 303);
  assert.equal(go.res.headers.get('location'), '/portfolio');
  const evil = await as(env, '/__staging/go', { real: OWNER, method: 'POST', form: { role: 'manager', to: '//evil.example' } });
  assert.equal(evil.res.headers.get('location'), '/my');
  // The app page on staging loads the bar's script; the script never ships in public/.
  const page = await as(env, '/my', { real: OWNER });
  assert.match(page.text, /<script type="module" src="\/__staging\/rolebar\.js"><\/script>/);
  const js = await as(env, '/__staging/rolebar.js', { real: OWNER });
  assert.equal(js.status, 200);
  assert.match(js.res.headers.get('content-type'), /javascript/);
  void ADMIN;
});

test('staging: the tests stand in for the owner with a CI key only', async () => {
  const env = await stagingEnv();
  // No CI key: no stand-in.
  assert.equal((await as(env, '/__staging/test-login', { method: 'POST', body: { as_owner: true } })).status, 403);
});

test('Reset the demo: owners only; the sample workspace shows every feature', async () => {
  const env = await stagingEnv();
  await as(env, '/api/me', { real: OWNER });
  assert.equal((await as(env, '/__staging/reset-demo', { real: STAFF, method: 'POST', form: {} })).status, 403);
  assert.equal((await as(env, '/__staging/flows', { real: STAFF })).status, 403);
  const r = await as(env, '/__staging/reset-demo', { real: OWNER, method: 'POST', form: {} });
  assert.equal(r.status, 303, r.text);
  assert.equal(r.res.headers.get('location'), '/__staging/flows?reset=7');

  const flows = await as(env, '/__staging/flows?reset=7', { real: OWNER });
  assert.equal(flows.status, 200);
  for (const r of Object.values(ROLE_PEOPLE)) assert.ok(flows.text.includes(r.label), r.label);
  assert.match(flows.text, /Reset the demo/);
  assert.match(flows.text, /staging-requests\.overyondrdev\.com/);
  assert.match(flows.text, new RegExp(`staging-assets\\.overyondrdev\\.com/a/${SAMPLE_ASSET}`));

  // As each role, through the API.
  const roleEnv = async (role) => {
    const t = testCookie((await as(env, '/__staging/act', { real: OWNER, method: 'POST', body: { role } })).res);
    return (path) => as(env, path, { real: OWNER, cookies: `yondr_test_session=${t}` });
  };
  const mira = await roleEnv('manager');
  const me = (await mira('/api/me')).data;
  const ws = me.workspaces[0].id;
  // Portfolio: On track, At risk and Off track.
  const pf = (await mira(`/api/portfolio?workspace=${ws}`)).data;
  const states = new Set(pf.projects.map((p) => p.latest && p.latest.status).filter(Boolean));
  for (const s of ['on_track', 'at_risk', 'off_track']) assert.ok(states.has(s), `portfolio has ${s}`);
  // Workload: Dana over capacity this week.
  const wl = (await mira(`/api/workload?workspace=${ws}`)).data;
  assert.equal(wl.scope, 'team');
  const dana = wl.rows.find((r) => r.email === TEST_PEOPLE.designer.email);
  assert.ok(dana && dana.over[0], `Dana over capacity: ${JSON.stringify(dana && dana.weeks[0])}`);
  // The project made from a Marketing Requests request, with its brief; Sam follows it as a viewer.
  const sam = await roleEnv('requester');
  const booth = await env.DB.prepare("SELECT id FROM projects WHERE source = 'requests' AND source_ref = ?").bind(SAMPLE_REQUEST.link_id).first();
  assert.ok(booth);
  const brief = (await sam(`/api/integrations/projects/${booth.id}/request`)).data;
  assert.ok(brief.request.brief.length >= 3);
  const pd = (await sam(`/api/projects/${booth.id}`)).data;
  assert.equal(pd.project.level, 'view');
  // The design task links the library's draft, In review.
  const design = pd.tasks.find((t) => t.title === 'Design the creative');
  const link = await env.DB.prepare("SELECT status FROM task_links WHERE task_id = ? AND type = 'asset' AND ref_id = ?").bind(design.id, SAMPLE_ASSET).first();
  assert.equal(link.status, 'In review');
  // Automations on, custom fields, dependencies, mentions in the Inbox.
  assert.ok((await env.DB.prepare('SELECT COUNT(*) AS n FROM automations WHERE enabled = 1').first()).n >= 5);
  assert.ok((await env.DB.prepare('SELECT COUNT(*) AS n FROM custom_fields').first()).n >= 3);
  assert.ok((await env.DB.prepare('SELECT COUNT(*) AS n FROM task_deps').first()).n >= 5);
  const danaInbox = (await (await roleEnv('designer'))('/api/inbox')).data;
  assert.ok(JSON.stringify(danaInbox).includes('mention'), 'Dana has @mentions in her Inbox');
  // Requests → Tasks is configured, so a request approved in the Requests twin lands here.
  assert.equal((await env.DB.prepare("SELECT value FROM settings WHERE key = 'requests_workspace_id'").first()).value, ws);
  // An archived project.
  assert.ok(await env.DB.prepare('SELECT id FROM projects WHERE archived_at IS NOT NULL').first());
});

test('staging: the end-to-end tests work in their own database; a test run never resets the demo', async () => {
  const env = await stagingEnv();
  const { fakeD1, fakeR2 } = await import('./helpers.js');
  env.DB_E2E = fakeD1();
  env.FILES = fakeR2();
  // The demo: an owner signed in for real resets it (the sample workspace), and a demo file sits in the bucket.
  assert.equal((await as(env, '/__staging/reset-demo', { real: OWNER, method: 'POST', csrf: false })).status, 303);
  await env.FILES.put('demo-file', new Uint8Array([1]));
  const demoWs = env.DB.sqlite.prepare('SELECT id FROM workspaces').all().map((r) => r.id);
  assert.equal(demoWs.length, 1);
  // A CI key (stored hash-only in the demo database, as today).
  const key = 'stgkey_' + 'k'.repeat(40);
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  env.DB.sqlite.prepare("INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, 'ci', 'x', 'now')").run(hash);
  // The tests' reset: their own database (with the sample), not the demo; their files only.
  await env.FILES.put('e2e/old-test-file', new Uint8Array([1]));
  const reset = await as(env, '/__staging/reset', { method: 'POST', body: {}, headers: { 'x-staging-key': key }, csrf: false });
  assert.equal(reset.status, 200);
  assert.deepEqual(env.DB.sqlite.prepare('SELECT id FROM workspaces').all().map((r) => r.id), demoWs, 'the demo is untouched');
  assert.equal(env.DB_E2E.sqlite.prepare('SELECT COUNT(*) AS n FROM workspaces').get().n, 1, 'the tests got their sample');
  assert.ok(env.FILES.map.has('demo-file'), 'demo files stay');
  assert.ok(!env.FILES.map.has('e2e/old-test-file'), 'the tests\' old files go');
  // A test session minted with the CI key works in the tests' database; the owner's own "Try it as" works in the demo.
  const login = await as(env, '/__staging/test-login', { method: 'POST', body: { as: TEST_PEOPLE.lead.email }, headers: { 'x-staging-key': key }, csrf: false });
  const tc = testCookie(login.res);
  const meE2e = (await as(env, '/api/me', { cookies: `yondr_test_session=${tc}` })).data;
  assert.equal(meE2e.workspaces[0].id, env.DB_E2E.sqlite.prepare('SELECT id FROM workspaces').get().id);
  const act = await as(env, '/__staging/act', { real: OWNER, method: 'POST', body: { role: 'lead' } });
  const meDemo = (await as(env, '/api/me', { real: OWNER, cookies: `yondr_test_session=${testCookie(act.res)}` })).data;
  assert.equal(meDemo.email, TEST_PEOPLE.lead.email);
  assert.deepEqual(meDemo.workspaces.map((w) => w.id), demoWs);
  // A forged scope (not signed by the staging key) is the demo at most, and still needs a valid session.
  const [h, , s] = tc.split('.');
  const p = Buffer.from(JSON.stringify({ typ: 'session', scope: 'e2e', email: TEST_PEOPLE.lead.email })).toString('base64url');
  assert.equal((await as(env, '/api/me', { cookies: `yondr_test_session=${h}.${p}.${s}` })).status, 401);
});

test('production: no tests\' database, ever (staging rules)', async () => {
  const { stagingProblems } = await import('../scripts/staging-rules.mjs');
  const fs = await import('node:fs');
  const strip = (t) => t.replace(/^\s*\/\/.*$/gm, '');
  const cfg = JSON.parse(strip(fs.readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  assert.deepEqual(stagingProblems(cfg), []);
  const bad = structuredClone(cfg);
  bad.d1_databases.push({ binding: 'DB_E2E', database_name: 'x', database_id: 'y' });
  assert.ok(stagingProblems(bad).some((p) => /DB_E2E/.test(p)));
  const same = structuredClone(cfg);
  same.env.staging.d1_databases.find((d) => d.binding === 'DB_E2E').database_id = same.env.staging.d1_databases[0].database_id;
  assert.ok(stagingProblems(same).some((p) => /different database/.test(p)));
});
