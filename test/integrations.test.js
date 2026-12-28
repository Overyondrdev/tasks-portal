// Integrations (src/integrations/): Marketing Requests → projects over the binding-only RequestsLink entrypoint, progress
// as the person, Settings → Integrations, and Asset Library assets on tasks with their review results.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestsLink } from '../src/index.js';
import { assetIdFrom, decide, resultKey } from '../src/integrations/assets.js';
import { cleanRequest, templateFor } from '../src/integrations/requests.js';
import { ADMIN, call, GUEST, makeEnv, OUTSIDER, OWNER, session, STAFF, task, world } from './helpers.js';

const APPROVER = 'dee.new@overyondr.com'; // the requester's manager: not in the workspace
const REQUESTER = 'gus.guest@overyondr.com';
const link = async (env, path, body) => {
  const pending = [];
  const res = await RequestsLink.fetch(new Request(`https://tasks.overyondrdev.com${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return { status: res.status, data: await res.json() };
};
const REQ = (extra = {}) => ({
  link_id: 'lnk-0123456789abcdef', request_ref: 'MR-12', title: 'Spring flyer', url: 'https://requests.overyondrdev.com/requests/MR-12',
  type_id: 'flyer', type_name: 'Flyer', due_date: '2027-01-15', requester: REQUESTER, approver: APPROVER, assignees: [STAFF],
  brief: [{ label: 'Objective', value: 'Fill the spring webinar' }, { label: 'Audience', value: 'Schools' }],
  files: [{ kind: 'file', name: 'logo.png', url: 'https://requests.overyondrdev.com/api/files/abc-123' },
    { kind: 'library', name: 'Yondr wordmark', asset_id: 'wmdark', url: 'https://assets.overyondrdev.com/a/wmdark/yondr-wordmark' }],
  ...extra,
});
async function configured(env) {
  const { ws } = await world(env);
  const r = await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws, templates: { flyer: 'content' } } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return ws;
}

/** A fake Asset Library behind the ASSETS binding: one asset whose review state the test sets. */
function fakeLibrary() {
  const lib = { review: null, version: { id: 'v1', number: 1, count: 1 }, seen: [], hidden: new Set() };
  lib.fetch = async (req) => {
    const u = new URL(req.url);
    const email = /yondr_session=([^;]+)/.test(req.headers.get('cookie') || '') ? 'someone' : null;
    lib.seen.push({ path: u.pathname, cookie: req.headers.get('cookie') });
    if (!email) return Response.json({ error: 'sign in' }, { status: 401 });
    const m = /^\/api\/linked\/assets\/([a-z0-9]+)$/.exec(u.pathname);
    if (m) {
      if (m[1] !== 'wmdark' || lib.hidden.has(m[1])) return Response.json({ error: 'Not found' }, { status: 404 });
      return Response.json({ asset: { id: 'wmdark', title: 'Yondr wordmark', variant: 'Dark Green', type: 'logo', published: false, url: 'https://assets.overyondrdev.com/a/wmdark/yondr-wordmark',
        review_url: 'https://assets.overyondrdev.com/a/wmdark/yondr-wordmark#review', thumb_url: 'https://assets.overyondrdev.com/files/a/wmdark/thumb', version: lib.version,
        review: lib.review, comments: { total: 3, open: 1 }, download_url: null } });
    }
    if (u.pathname === '/api/linked/assets') return Response.json({ assets: [{ id: 'wmdark', title: 'Yondr wordmark', url: 'https://assets.overyondrdev.com/a/wmdark/x', thumb_url: 'x', version_number: 1 }] });
    if (u.pathname === '/files/a/wmdark/thumb') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } });
    return new Response('nf', { status: 404 });
  };
  return lib;
}

test('Requests → project: the configured workspace and template, the people, the Deliver task, the brief and the links', async () => {
  const lib = fakeLibrary();
  const env = await makeEnv({ ASSETS: lib });
  const ws = await configured(env);
  const r = await link(env, '/link/requests', REQ());
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.created, true);
  const pid = r.data.project_id;
  assert.equal(r.data.url, `https://tasks.overyondrdev.com/p/${pid}`);
  const p = env.DB.sqlite.prepare('SELECT * FROM projects WHERE id = ?').get(pid);
  assert.deepEqual([p.workspace_id, p.source, p.due_date, p.created_by, p.name], [ws, 'requests', '2027-01-15', APPROVER, 'Spring flyer']);
  assert.equal(p.board_by, 'section', 'the Content calendar template chosen for flyers');
  const roles = Object.fromEntries(env.DB.sqlite.prepare('SELECT email, role FROM project_members WHERE project_id = ?').all(pid).map((m) => [m.email, m.role]));
  assert.deepEqual(roles, { [APPROVER]: 'viewer', [STAFF]: 'admin', [REQUESTER]: 'viewer' });
  const deliver = env.DB.sqlite.prepare("SELECT * FROM tasks WHERE project_id = ? AND title = 'Deliver: Spring flyer'").get(pid);
  assert.deepEqual([deliver.assignee_email, deliver.due_date, deliver.priority], [STAFF, '2027-01-15', 'high']);
  assert.ok(env.DB.sqlite.prepare('SELECT 1 FROM task_followers WHERE task_id = ? AND email = ?').get(deliver.id, REQUESTER), 'the requester follows it');
  const links = env.DB.sqlite.prepare('SELECT type, ref_id FROM task_links WHERE task_id = ? ORDER BY type').all(deliver.id).map((l) => `${l.type}:${l.ref_id}`);
  assert.deepEqual(links, ['asset:wmdark', 'file:abc-123', 'request:MR-12']);
  // The brief, read-only, for anyone who can see the project; 404 for others.
  const br = await call(env, `/api/integrations/projects/${pid}/request`, { as: REQUESTER });
  assert.equal(br.status, 200);
  assert.deepEqual(br.data.request.brief.map((l) => l.label), ['Objective', 'Audience']);
  assert.equal(br.data.request.files.length, 2);
  assert.equal((await call(env, `/api/integrations/projects/${pid}/request`, { as: OUTSIDER })).status, 404);
  // Idempotent: the same link_id again is the same project; a new assignee joins it.
  const again = await link(env, '/link/requests', REQ({ assignees: [STAFF, ADMIN] }));
  assert.deepEqual([again.status, again.data.project_id, again.data.created], [200, pid, false]);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM projects WHERE source = 'requests'").get().n, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT role FROM project_members WHERE project_id = ? AND email = ?').get(pid, ADMIN).role, 'member');
});

test('Requests → project: not configured is a 409 (Requests retries); bad input is refused; only via the entrypoint', async () => {
  const env = await makeEnv();
  await world(env);
  const r = await link(env, '/link/requests', REQ());
  assert.deepEqual([r.status, r.data.code], [409, 'not_configured']);
  assert.equal((await link(env, '/link/requests', REQ({ link_id: 'x' }))).status, 400);
  assert.equal((await link(env, '/link/requests', REQ({ approver: 'someone@example.com' }))).status, 400);
  // /link/* is not part of the public app: from the internet it is just an unknown path (sign-in first, then 404).
  const pub = await call(env, '/link/requests', { method: 'POST', as: OWNER, body: REQ() });
  assert.notEqual(pub.status, 201);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM projects WHERE source = 'requests'").get().n, 0);
  // Anything else through the entrypoint is the normal app: signed out → 401.
  assert.equal((await RequestsLink.fetch(new Request('https://tasks.overyondrdev.com/api/me'), env, { waitUntil() {} })).status, 401);
});

test('progress as the person and status for "ready to deliver"', async () => {
  const env = await makeEnv({ ASSETS: fakeLibrary() });
  await configured(env);
  const { data } = await link(env, '/link/requests', REQ({ files: [] }));
  const lid = REQ().link_id;
  const pr = await call(env, `/api/integrations/requests/${lid}/progress`, { as: REQUESTER });
  assert.equal(pr.status, 200, JSON.stringify(pr.data));
  assert.equal(pr.data.project_id, data.project_id);
  assert.equal(pr.data.status, 'Planned');
  assert.ok(pr.data.total > 1, 'the template\'s tasks and the Deliver task');
  assert.equal(pr.data.complete, false);
  assert.ok(pr.data.next_due && pr.data.next_due.date);
  assert.equal((await call(env, `/api/integrations/requests/${lid}/progress`, { as: OUTSIDER })).status, 404, 'can\'t see the project here');
  assert.equal((await call(env, `/api/integrations/requests/nope-nope-nope/progress`, { as: OWNER })).status, 404);
  // Complete every top-level task: complete, 100 %.
  for (const t of env.DB.sqlite.prepare('SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULL').all(data.project_id)) {
    assert.equal((await call(env, `/api/tasks/${t.id}/complete`, { method: 'POST', as: STAFF, body: { done: true } })).status, 200);
  }
  const st = await link(env, `/link/requests/${lid}/status`);
  assert.deepEqual([st.status, st.data.complete, st.data.percent], [200, true, 100]);
  assert.equal((await call(env, `/api/integrations/requests/${lid}/progress`, { as: REQUESTER })).data.status, 'Complete');
});

test('the request delivered in Requests: Deliver done, "Delivered", the open tasks asked about (once); cancelled archives, reopened restores', async () => {
  const env = await makeEnv({ ASSETS: fakeLibrary() });
  await configured(env);
  const { data } = await link(env, '/link/requests', REQ({ files: [] }));
  const lid = REQ().link_id;
  const pid = data.project_id;
  const deliverId = env.DB.sqlite.prepare("SELECT deliver_task_id AS id FROM request_links WHERE link_id = ?").get(lid).id;
  const before = env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND completed_at IS NULL AND parent_id IS NULL').get(pid).n;
  assert.ok(before > 1);
  // Bad input and unknown links.
  assert.equal((await link(env, `/link/requests/${lid}/state`, { state: 'done-ish' })).status, 400);
  const none = await link(env, '/link/requests/nope-nope-nope/state', { state: 'delivered' });
  assert.deepEqual([none.status, none.data.code], [404, 'no_link']);
  // Delivered (accepted counts the same): Deliver is done, nothing else is closed, the project's admin is asked once.
  const d = await link(env, `/link/requests/${lid}/state`, { state: 'accepted', at: '2026-12-12T10:00:00.000Z', by: REQUESTER });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.deepEqual([d.data.state, d.data.changed, d.data.open_tasks], ['delivered', true, before - 1]);
  assert.ok(env.DB.sqlite.prepare('SELECT completed_at FROM tasks WHERE id = ?').get(deliverId).completed_at, 'Deliver is done');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND completed_at IS NULL AND parent_id IS NULL').get(pid).n, before - 1, 'other tasks stay open');
  const asked = env.DB.sqlite.prepare("SELECT recipient FROM notifications WHERE project_id = ? AND last_kind = 'request_delivered'").all(pid).map((n) => n.recipient);
  assert.deepEqual(asked, [STAFF], 'the project admin, not the requester');
  assert.equal(env.DB.sqlite.prepare("SELECT status FROM task_links WHERE task_id = ? AND type = 'request'").get(deliverId).status, 'Delivered');
  const pr = await call(env, `/api/integrations/requests/${lid}/progress`, { as: REQUESTER });
  assert.deepEqual([pr.data.status, pr.data.request_state], ['Delivered', 'delivered']);
  assert.equal((await call(env, `/api/integrations/projects/${pid}/request`, { as: REQUESTER })).data.request.state, 'delivered');
  // Idempotent: again changes nothing and asks no one twice.
  const again = await link(env, `/link/requests/${lid}/state`, { state: 'delivered' });
  assert.equal(again.data.changed, false);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE project_id = ? AND last_kind = 'request_delivered'").get(pid).n, 1);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'integration.requests.state' AND target = ?").get(pid).n, 1, 'audited once');
  // Reopened, then cancelled: archived (not trashed); reopened again: back.
  assert.equal((await link(env, `/link/requests/${lid}/state`, { state: 'reopened' })).data.changed, true);
  assert.equal((await call(env, `/api/integrations/requests/${lid}/progress`, { as: REQUESTER })).data.request_state, null);
  const c = await link(env, `/link/requests/${lid}/state`, { state: 'cancelled' });
  assert.equal(c.data.archived, true);
  const p = env.DB.sqlite.prepare('SELECT archived_at, trashed_at FROM projects WHERE id = ?').get(pid);
  assert.ok(p.archived_at && !p.trashed_at);
  assert.equal((await call(env, `/api/integrations/requests/${lid}/progress`, { as: REQUESTER })).data.status, 'Cancelled');
  const r = await link(env, `/link/requests/${lid}/state`, { state: 'reopened' });
  assert.equal(r.data.unarchived, true);
  assert.equal(env.DB.sqlite.prepare('SELECT archived_at FROM projects WHERE id = ?').get(pid).archived_at, null);
});

test('Settings → Integrations: Requests unreachable lists each type once, with its latest name', async () => {
  const env = await makeEnv({ ASSETS: fakeLibrary() });
  await configured(env);
  await link(env, '/link/requests', REQ({ files: [], link_id: 'lnk-aaaaaaaaaaaa', type_id: 'presentation', type_name: 'Event kit' }));
  await new Promise((r) => setTimeout(r, 5));
  await link(env, '/link/requests', REQ({ files: [], link_id: 'lnk-bbbbbbbbbbbb', request_ref: 'MR-13', type_id: 'presentation', type_name: 'Presentation' }));
  await link(env, '/link/requests', REQ({ files: [], link_id: 'lnk-cccccccccccc', request_ref: 'MR-14' }));
  const g = await call(env, '/api/integrations/settings', { as: OWNER });
  assert.equal(g.data.requests.types_from, 'seen', 'no REQUESTS binding here');
  assert.deepEqual(g.data.requests.types, [{ id: 'flyer', name: 'Flyer' }, { id: 'presentation', name: 'Presentation' }]);
});

test('Settings → Integrations: owners and admins only; templates must exist', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  assert.equal((await call(env, '/api/integrations/settings', { as: STAFF })).status, 403);
  assert.equal((await call(env, '/api/integrations/settings', { method: 'PUT', as: STAFF, body: { requests: { workspace_id: ws } } })).status, 403);
  const g = await call(env, '/api/integrations/settings', { as: OWNER });
  assert.equal(g.status, 200);
  assert.equal(g.data.requests.workspace_id, null);
  const bad = await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws, templates: { flyer: 'nope' } } } });
  assert.equal(bad.status, 400);
  const ok = await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws, templates: { flyer: 'event', '*': 'campaign' } } } });
  assert.deepEqual(ok.data.requests.templates, { flyer: 'event', '*': 'campaign' });
  assert.ok(ok.data.templates.some((t) => t.id === 'campaign'));
  // CSRF as everywhere: no header, no change.
  assert.equal((await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, csrf: false, body: { requests: { workspace_id: '' } } })).status, 403);
});

test('assets on tasks: link by URL (as the person), thumbnail proxied, review results move the task once', async () => {
  const lib = fakeLibrary();
  const env = await makeEnv({ ASSETS: lib });
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Design the flyer', assignee: STAFF, status: 'doing' });
  // Someone else's site, or a made-up asset: refused.
  assert.equal((await call(env, `/api/tasks/${t.id}/assets`, { method: 'POST', as: STAFF, body: { asset: 'https://evil.example/a/wmdark' } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${t.id}/assets`, { method: 'POST', as: STAFF, body: { asset: 'zzz' } })).data.code, 'asset_not_found');
  assert.equal((await call(env, `/api/tasks/${t.id}/assets`, { method: 'POST', as: GUEST, body: { asset: 'wmdark' } })).status, 404, 'no access to the task');
  lib.review = { state: 'in_review', label: 'In review', version_id: 'v1', current: true, at: '2026-12-01T00:00:00Z' };
  const l = await call(env, `/api/tasks/${t.id}/assets`, { method: 'POST', as: STAFF, body: { asset: 'https://assets.overyondrdev.com/a/wmdark/yondr-wordmark' } });
  assert.equal(l.status, 201, JSON.stringify(l.data));
  assert.equal(l.data.asset.thumb, '/api/integrations/assets/wmdark/thumb');
  assert.ok(lib.seen.every((s) => /^yondr_session=[^;]+$/.test(s.cookie)), 'only the Yondr session is forwarded');
  const img = await call(env, '/api/integrations/assets/wmdark/thumb', { as: STAFF });
  assert.equal(img.status, 200);
  assert.equal(img.res.headers.get('content-type'), 'image/webp');
  // Viewing: In review (the baseline) changes nothing.
  let v = await call(env, `/api/tasks/${t.id}/assets`, { as: STAFF });
  assert.deepEqual([v.data.assets[0].review.state, v.data.assets[0].comments.total, v.data.task.status], ['in_review', 3, 'doing']);
  // Approved for the current version → Done, once, with an audit line by "Asset Library".
  lib.review = { state: 'approved', label: 'Approved', version_id: 'v1', current: true, at: new Date(Date.now() + 1000).toISOString() };
  v = await call(env, `/api/tasks/${t.id}/assets`, { as: ADMIN });
  assert.equal(v.data.task.status, 'done');
  const act = env.DB.sqlite.prepare("SELECT actor, detail FROM activity WHERE task_id = ? AND action = 'review_result'").all(t.id);
  assert.equal(act.length, 1);
  assert.equal(act[0].actor, 'asset-library');
  assert.match(act[0].detail, /"state":"approved"/);
  assert.equal(env.DB.sqlite.prepare("SELECT status FROM task_links WHERE task_id = ? AND type = 'asset'").get(t.id).status, 'Approved');
  // A person reopens it: the same result never moves it again.
  await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { status: 'review' } });
  v = await call(env, `/api/tasks/${t.id}/assets`, { as: STAFF });
  assert.equal(v.data.task.status, 'review');
  // Changes requested (a new result) → back to Doing, and the assignee hears about it.
  lib.review = { state: 'changes_requested', label: 'Changes requested', version_id: 'v1', current: true, at: new Date(Date.now() + 2000).toISOString() };
  v = await call(env, `/api/tasks/${t.id}/assets`, { as: ADMIN });
  assert.equal(v.data.task.status, 'doing');
  const n = env.DB.sqlite.prepare("SELECT kinds FROM notifications WHERE recipient = ? AND task_id = ?").all(STAFF, t.id);
  assert.ok(n.some((x) => x.kinds.includes('changes_requested')));
  // An approval of an older version doesn't count.
  lib.version = { id: 'v2', number: 2, count: 2 };
  lib.review = { state: 'approved', label: 'Approved', version_id: 'v1', current: false, at: new Date(Date.now() + 3000).toISOString() };
  v = await call(env, `/api/tasks/${t.id}/assets`, { as: STAFF });
  assert.equal(v.data.task.status, 'doing');
  // Someone who can't see the asset in the library: shown as not visible, nothing moves.
  lib.hidden.add('wmdark');
  v = await call(env, `/api/tasks/${t.id}/assets`, { as: STAFF });
  assert.equal(v.data.assets[0].visible, false);
});

test('a person who moved the task after the result wins', async () => {
  const lib = fakeLibrary();
  const env = await makeEnv({ ASSETS: lib });
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Photos', assignee: STAFF });
  await call(env, `/api/tasks/${t.id}/assets`, { method: 'POST', as: STAFF, body: { asset: 'wmdark' } });
  const at = new Date(Date.now() + 500).toISOString();
  lib.review = { state: 'approved', label: 'Approved', version_id: 'v1', current: true, at };
  await new Promise((r) => setTimeout(r, 700));
  await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { status: 'review' } }); // after the result
  const v = await call(env, `/api/tasks/${t.id}/assets`, { as: STAFF });
  assert.equal(v.data.task.status, 'review');
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM activity WHERE task_id = ? AND action = 'review_result'").get(t.id).n, 0);
});

test('pure rules: asset links, review keys, decisions, templates, request cleaning', () => {
  assert.equal(assetIdFrom('https://assets.overyondrdev.com/a/abc123/some-slug'), 'abc123');
  assert.equal(assetIdFrom('abc123'), 'abc123');
  assert.equal(assetIdFrom('https://assets.overyondrdev.com.evil.example/a/abc'), null);
  assert.equal(assetIdFrom('http://assets.overyondrdev.com/a/abc'), null);
  assert.equal(assetIdFrom('https://staging-assets.overyondrdev.com/a/abc', { ASSETS_URL: 'https://staging-assets.overyondrdev.com' }), 'abc');
  const r = { state: 'approved', version_id: 'v1', current: true, at: '2026-12-10T10:00:00Z' };
  const w = { applied: null, linked_at: '2026-12-09T00:00:00Z' };
  assert.equal(decide({ review: r, task: { status: 'doing' }, watch: w }), 'done');
  assert.equal(decide({ review: r, task: { status: 'done' }, watch: w }), null);
  assert.equal(decide({ review: r, task: { status: 'doing' }, watch: { ...w, applied: resultKey(r) } }), null, 'once');
  assert.equal(decide({ review: r, task: { status: 'doing' }, watch: { ...w, linked_at: '2026-12-11T00:00:00Z' } }), null, 'before the link');
  assert.equal(decide({ review: r, task: { status: 'doing' }, watch: w, movedByPersonAfter: true }), null);
  assert.equal(decide({ review: { ...r, current: false }, task: { status: 'doing' }, watch: w }), null);
  assert.equal(decide({ review: { ...r, state: 'changes_requested' }, task: { status: 'done' }, watch: w }), 'doing');
  assert.equal(decide({ review: { ...r, state: 'in_review' }, task: { status: 'done' }, watch: w }), null);
  assert.equal(templateFor({ flyer: 'event', '*': 'content' }, 'flyer'), 'event');
  assert.equal(templateFor({ '*': 'content' }, 'deck'), 'content');
  assert.equal(templateFor({}, 'deck'), 'campaign');
  const c = cleanRequest(REQ({ files: [{ kind: 'file', name: 'x', url: 'javascript:alert(1)' }], url: 'https://evil.example/r' }), { ALLOWED_EMAIL_DOMAINS: 'overyondr.com' });
  assert.deepEqual([c.files.length, c.url], [0, null]);
});

test('staging: the other twins\' fictional people are accepted with their keys, on staging only', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const JWK = JSON.stringify({ kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid: 'peer' });
  const b64u = (b) => Buffer.from(b).toString('base64url');
  const tok = async (email) => {
    const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'peer', typ: 'JWT' }));
    const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp: Date.now() / 1000 + 600, email, staging_test: true }));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${b64u(sig)}`;
  };
  const own = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const ownPub = await crypto.subtle.exportKey('jwk', own.publicKey);
  const st = await makeEnv({ STAGING: '1', STAGING_TEST_JWK: JSON.stringify({ ...ownPub, kid: 'own' }), STAGING_REQUESTS_TEST_JWK: JWK });
  const me = (env, email, base = 'https://staging-tasks.overyondrdev.com') => call(env, '/api/me', { as: null, base, headers: { cookie: `yondr_test_session=${'x'}` } }).then(async () => call(env, '/api/me', { as: null, base, headers: { cookie: `yondr_test_session=${await tok(email)}` } }));
  const r = await me(st, 'sam.requester@overyondr.com');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.email, 'sam.requester@overyondr.com');
  assert.equal((await me(st, STAFF)).status, 401, 'not one of its people');
  const prod = await makeEnv({ STAGING_REQUESTS_TEST_JWK: JWK });
  assert.equal((await me(prod, 'sam.requester@overyondr.com', 'https://tasks.overyondrdev.com')).status, 401);
  void session;
});

test('Requests → project with steps (the marketing task framework): one task per step, its person and dates, each waiting for the one before; only the first person hears now; the lead hears at 3 working days late', async () => {
  const env = await makeEnv();
  await configured(env);
  const steps = [
    { key: 'confirm', team: 'P', title: 'Confirm piece and use', assignee: STAFF, start_date: '2027-03-02', due_date: '2027-03-02', escalate_to: OWNER },
    { key: 'design', team: 'B', title: 'Design the layout', assignee: ADMIN, start_date: '2027-03-03', due_date: '2027-03-04', escalate_to: OWNER },
    { key: 'review', team: 'Q', title: 'Review the draft', start_date: '2027-03-05', due_date: '2027-03-08' },
    { key: 'report', team: 'G', title: 'Report at 30 days', assignee: ADMIN, after: true },
  ];
  const r = await link(env, '/link/requests', REQ({ steps }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const pid = r.data.project_id;
  const p = env.DB.sqlite.prepare('SELECT * FROM projects WHERE id = ?').get(pid);
  assert.equal(p.owner_email, STAFF, 'the owner runs the project');
  const t = Object.fromEntries(env.DB.sqlite.prepare('SELECT * FROM tasks WHERE project_id = ?').all(pid).map((x) => [x.title, x]));
  assert.deepEqual(Object.keys(t).sort(), ['Confirm piece and use', 'Deliver: Spring flyer', 'Design the layout', 'Report at 30 days', 'Review the draft (the requester)']);
  assert.deepEqual([t['Design the layout'].assignee_email, t['Design the layout'].due_date], [ADMIN, '2027-03-04']);
  assert.equal(t['Review the draft (the requester)'].assignee_email, STAFF, 'the owner chases requester steps');
  const deps = env.DB.sqlite.prepare('SELECT task_id, blocked_by FROM task_deps').all();
  assert.deepEqual(deps.map((d) => [d.task_id, d.blocked_by]).sort(), [
    [t['Design the layout'].id, t['Confirm piece and use'].id],
    [t['Review the draft (the requester)'].id, t['Design the layout'].id],
  ].sort());
  const roles = Object.fromEntries(env.DB.sqlite.prepare('SELECT email, role FROM project_members WHERE project_id = ?').all(pid).map((m) => [m.email, m.role]));
  assert.equal(roles[ADMIN], 'member');
  assert.equal(roles[OWNER], 'member', 'the lead can take or hand off a step');
  // Only the Deliver task and the first step tell their person now; ADMIN's steps wait for their turn.
  const inbox = env.DB.sqlite.prepare("SELECT recipient FROM notifications WHERE recipient = ?").all(ADMIN);
  assert.equal(inbox.length, 0, JSON.stringify(env.DB.sqlite.prepare("SELECT kinds, snippet, project_id, task_id FROM notifications WHERE recipient = ?").all(ADMIN)));
  // No template: the project holds only the request's steps (and Deliver).
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?').get(pid).n, 5);
  // The lead: told once, 3 working days after the due date (Thu 31 Dec → Tue 5 Jan).
  const { leadEscalations } = await import('../src/jobs.js');
  const ctx = { waitUntil() {} };
  assert.equal(await leadEscalations(env, ctx, new Date('2027-03-04T15:00:00Z')), 0, 'two working days late: not yet');
  assert.equal(await leadEscalations(env, ctx, new Date('2027-03-05T15:00:00Z')), 1, 'the first step (due Tue 2 Mar) is 3 working days late');
  assert.equal(await leadEscalations(env, ctx, new Date('2027-03-09T15:00:00Z')), 1, 'the design step (due Thu 4 Mar) reaches 3 on Tue 9 Mar');
  assert.equal(await leadEscalations(env, ctx, new Date('2027-03-10T15:00:00Z')), 0, 'once');
  assert.ok(env.DB.sqlite.prepare("SELECT 1 FROM notifications WHERE recipient = ? AND task_id = ?").get(OWNER, t['Design the layout'].id));
});

test('cleanSteps keeps only known teams, valid dates and Yondr people', async () => {
  const { cleanSteps } = await import('../src/integrations/requests.js');
  const out = cleanSteps([{ team: 'B', title: 'Design', assignee: 'x@gmail.com', due_date: 'soon' }, { team: 'Z', title: 'Nope' }, { team: 'P', title: '' }]);
  assert.deepEqual(out.map((s) => [s.team, s.assignee, s.due_date]), [['B', null, null]]);
});

test('steps are resumable: a re-send after a part-way failure adds only the missing steps, never a second copy', async () => {
  const env = await makeEnv();
  await configured(env);
  const steps = [
    { key: 'confirm', team: 'P', title: 'Confirm', assignee: STAFF, due_date: '2026-12-29' },
    { key: 'design', team: 'B', title: 'Design', assignee: ADMIN, due_date: '2026-12-31' },
  ];
  const r = await link(env, '/link/requests', REQ({ steps: steps.slice(0, 1) }));
  assert.equal(r.status, 201);
  const again = await link(env, '/link/requests', REQ({ steps }));
  assert.equal(again.status, 200);
  const titles = env.DB.sqlite.prepare('SELECT title FROM tasks WHERE project_id = ? ORDER BY title').all(r.data.project_id).map((t) => t.title);
  assert.deepEqual(titles, ['Confirm', 'Deliver: Spring flyer', 'Design']);
  const third = await link(env, '/link/requests', REQ({ steps }));
  assert.equal(third.status, 200);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?').get(r.data.project_id).n, 3);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM sections WHERE project_id = ? AND name = 'Brand Marketing'").get(r.data.project_id).n, 1);
});

test('working days: US federal holidays and Christmas to New Year are closed (src/holidays.js)', async () => {
  const { isWorkingDay } = await import('../src/holidays.js');
  assert.equal(isWorkingDay('2026-12-24'), true);
  for (const d of ['2026-12-25', '2026-12-28', '2026-12-31', '2027-01-01', '2027-01-18', '2027-07-05', '2027-11-25']) assert.equal(isWorkingDay(d), false, d);
  assert.equal(isWorkingDay('2027-01-04'), true);
});
