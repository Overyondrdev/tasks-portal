// The Worker end to end (through fetch): sign-in, CSRF, roles, tasks, ordering, recurrence, comments, the Inbox
// (bundling, no duplicates, read cancels email), emails, attachments, trash, Ops, the integration seam, staging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, BASE, call, GUEST, makeEnv, NEWBIE, OUTSIDER, OWNER, STAFF, task, world } from './helpers.js';
import { runJobs, sendPendingEmails } from '../src/jobs.js';
import { ADDED_COLUMNS, SCHEMA_VERSION, SCHEMA, storedVersion } from '../src/schema.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

test('signed out: pages go to the Yondr sign-in, the API answers 401; public files stay public', async () => {
  const env = await makeEnv();
  const page = await call(env, '/my', { as: null });
  assert.equal(page.status, 302);
  assert.match(page.res.headers.get('location'), /^https:\/\/auth\.overyondrdev\.com\/login\?return=/);
  assert.equal((await call(env, '/api/me', { as: null })).status, 401);
  assert.equal((await call(env, '/files/abcdefgh', { as: null })).status, 302);
  for (const p of ['/manifest.webmanifest', '/sw.js', '/icons/icon-192.png', '/robots.txt']) assert.equal((await call(env, p, { as: null })).status, 200, p);
  const sw = await call(env, '/sw.js', { as: null });
  assert.equal(sw.res.headers.get('service-worker-allowed'), '/');
  assert.doesNotMatch(sw.text, /__BUILD__|'__MODULES__'|__HASH__/, 'the build fills in the service worker');
  // A personal Gmail session (wrong domain) is refused like no session.
  assert.equal((await call(env, '/api/me', { as: 'someone@gmail.com' })).status, 401);
});

test('pages carry a strict CSP that allows the people picker and the feedback widget', async () => {
  const env = await makeEnv();
  const r = await call(env, '/my');
  assert.equal(r.status, 200);
  const csp = r.res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' https:\/\/auth\.overyondrdev\.com https:\/\/feedback\.overyondrdev\.com;/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /img-src [^;]*https:\/\/lh3\.googleusercontent\.com/, 'Google photos for the avatars (UI kit)');
  assert.match(csp, /connect-src [^;]*https:\/\/auth\.overyondrdev\.com/, 'photos and names from the directory');
  assert.match(r.text, /data-project="tasks"/);
});

test('CSRF: changes need X-Yondr-Tasks and the site’s own Origin', async () => {
  const env = await makeEnv();
  assert.equal((await call(env, '/api/workspaces', { method: 'POST', body: { name: 'X' }, csrf: false })).status, 403);
  assert.equal((await call(env, '/api/workspaces', { method: 'POST', body: { name: 'X' }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(env, '/api/workspaces', { method: 'POST', body: { name: 'X' }, headers: { origin: 'https://ops.overyondrdev.com' } })).status, 403, 'Ops origin only on /api/ops/roles');
  assert.equal((await call(env, '/api/workspaces', { method: 'POST', body: { name: 'X' } })).status, 201);
});

test('schema: one stored version; a cold start reads one row', async () => {
  const env = await makeEnv();
  await call(env, '/api/me');
  assert.equal(await storedVersion(env.DB), SCHEMA_VERSION);
  // Bump SCHEMA_VERSION whenever SCHEMA changes: this fingerprint is the reminder.
  const fp = createHash('sha256').update(JSON.stringify(SCHEMA)).digest('hex').slice(0, 12);
  const known = JSON.parse(readFileSync(new URL('./schema-fingerprint.json', import.meta.url), 'utf8'));
  assert.equal(known[SCHEMA_VERSION], fp, `SCHEMA changed: bump SCHEMA_VERSION to ${SCHEMA_VERSION + 1} and record ${fp} in test/schema-fingerprint.json`);
});

test('schema upgrade: a database at 4 (main: request state columns, no My board) gets personal_boards at 5', async () => {
  // Main shipped SCHEMA_VERSION 4 (three request_links columns) before My board; My board is 5, so databases already at
  // 4, production included, still get its table on the next cold start.
  assert.ok(SCHEMA_VERSION >= 5, 'My board must be newer than main\'s 4');
  const env = await makeEnv();
  const db = env.DB;
  await db.batch(SCHEMA.filter((s) => !/personal_boards/.test(s)).map((s) => db.prepare(s)));
  for (const [t, c, type] of ADDED_COLUMNS) await db.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`).run();
  await db.prepare("INSERT INTO schema_meta (key, value, updated_at) VALUES ('schema_version', '4', ?)").bind(new Date().toISOString()).run();
  const before = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'personal_boards'").first();
  assert.equal(before, null, 'the version-4 database has no personal_boards yet');
  const me = await call(env, '/api/me');
  assert.equal(me.status, 200);
  assert.equal(await storedVersion(db), SCHEMA_VERSION);
  assert.ok(me.data.board_id, 'the first visit after the upgrade makes the board');
  const row = await db.prepare('SELECT project_id FROM personal_boards WHERE email = ?').bind(STAFF).first();
  assert.equal(row && row.project_id, me.data.board_id);
});

test('workspaces, projects and roles are enforced in the Worker', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  // Members see and edit workspace projects.
  assert.equal((await call(env, `/api/projects/${project}`, { as: STAFF })).status, 200);
  const t = await task(env, STAFF, { project_id: project, title: 'Draft copy' });
  // Guests see nothing until added; then only what their role allows.
  assert.equal((await call(env, `/api/projects/${project}`, { as: GUEST })).status, 404);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { as: GUEST })).status, 404);
  assert.equal((await call(env, `/api/projects/${project}/members`, { method: 'PUT', as: STAFF, body: { email: GUEST, role: 'viewer' } })).status, 403, 'members don’t manage projects');
  assert.equal((await call(env, `/api/projects/${project}/members`, { method: 'PUT', as: OWNER, body: { email: GUEST, role: 'viewer' } })).status, 200);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { as: GUEST })).status, 200);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: GUEST, body: { title: 'x' } })).status, 403);
  assert.equal((await call(env, `/api/tasks/${t.id}/comments`, { method: 'POST', as: GUEST, body: { body: 'Looks good' } })).status, 201, 'viewers comment');
  assert.equal((await call(env, '/api/projects', { method: 'POST', as: GUEST, body: { workspace_id: ws, name: 'Mine' } })).status, 403);
  // People outside the workspace see nothing at all.
  assert.equal((await call(env, `/api/workspaces/${ws}`, { as: OUTSIDER })).status, 404);
  assert.equal((await call(env, `/api/projects/${project}`, { as: OUTSIDER })).status, 404);
  // Private projects: only their members (and workspace owners/admins).
  const priv = (await call(env, '/api/projects', { method: 'POST', as: STAFF, body: { workspace_id: ws, name: 'Secret', privacy: 'private' } })).data.id;
  assert.equal((await call(env, `/api/projects/${priv}`, { as: STAFF })).status, 200);
  assert.equal((await call(env, `/api/projects/${priv}`, { as: ADMIN })).status, 200);
  const ws2 = await call(env, `/api/workspaces/${ws}`, { as: GUEST });
  assert.ok(!ws2.data.projects.some((p) => p.id === priv));
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  assert.equal((await call(env, `/api/projects/${priv}`, { as: NEWBIE })).status, 404);
  // Only owners make owners; the last owner stays.
  assert.equal((await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: ADMIN, body: { email: STAFF, role: 'owner' } })).status, 403);
  assert.equal((await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: OWNER, role: 'member' } })).status, 409);
  // An assignee must be able to see the project.
  const r = await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { assignee: OUTSIDER } });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'assignee_no_access');
});

test('tasks: create, change, move (fractional ranks), complete, subtasks, checklist, dependencies', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const pd = (await call(env, `/api/projects/${project}`)).data;
  assert.equal(pd.sections.length, 1);
  const a = await task(env, STAFF, { project_id: project, title: 'A' });
  const b = await task(env, STAFF, { project_id: project, title: 'B' });
  const c = await task(env, STAFF, { project_id: project, title: 'C', position: 'top' });
  const order = async () => (await call(env, `/api/projects/${project}`)).data.tasks.filter((t) => !t.parent_id).sort((x, y) => (x.rank < y.rank ? -1 : 1)).map((t) => t.title);
  assert.deepEqual(await order(), ['C', 'A', 'B']);
  // Move B between C and A: one row changes.
  const between = (await import('../public/js/rank.js')).rankBetween(c.rank, a.rank);
  await call(env, `/api/tasks/${b.id}`, { method: 'PATCH', body: { rank: between } });
  assert.deepEqual(await order(), ['C', 'B', 'A']);
  assert.equal((await call(env, `/api/tasks/${b.id}`, { method: 'PATCH', body: { rank: 'not a rank!' } })).status, 400);
  // A second section, and moving into it.
  const s2 = (await call(env, `/api/projects/${project}/sections`, { method: 'POST', body: { name: 'Later' } })).data;
  const moved = (await call(env, `/api/tasks/${a.id}`, { method: 'PATCH', body: { section_id: s2.id } })).data.task;
  assert.equal(moved.section_id, s2.id);
  // Status and completion are one fact.
  const done = (await call(env, `/api/tasks/${a.id}`, { method: 'PATCH', body: { status: 'done' } })).data.task;
  assert.ok(done.completed_at);
  const reopened = (await call(env, `/api/tasks/${a.id}/complete`, { method: 'POST', body: { done: false } })).data.task;
  assert.equal(reopened.completed_at, null);
  assert.equal(reopened.status, 'todo');
  // Dates must make sense.
  assert.equal((await call(env, `/api/tasks/${a.id}`, { method: 'PATCH', body: { start_date: '2026-12-20', due_date: '2026-12-10' } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${a.id}`, { method: 'PATCH', body: { due_date: '2026-02-30' } })).status, 400);
  // Subtasks (one level), checklist, tags.
  const sub = await task(env, STAFF, { parent_id: c.id, title: 'Sub' });
  assert.equal((await call(env, '/api/tasks', { method: 'POST', body: { parent_id: sub.id, title: 'Too deep' } })).status, 400);
  const item = (await call(env, `/api/tasks/${c.id}/checklist`, { method: 'POST', body: { text: 'Check spelling' } })).data;
  await call(env, `/api/checklist/${item.id}`, { method: 'PATCH', body: { done: true } });
  await call(env, `/api/tasks/${c.id}`, { method: 'PATCH', body: { tags: ['Social', '#email', 'social'] } });
  const det = (await call(env, `/api/tasks/${c.id}`)).data;
  assert.equal(det.subtasks.length, 1);
  assert.equal(det.checklist[0].done, true);
  assert.deepEqual(det.task.tags, ['email', 'social']);
  assert.equal(det.task.subtasks, 1);
  // Dependencies, with no cycles.
  assert.equal((await call(env, `/api/tasks/${c.id}/deps`, { method: 'POST', body: { blocked_by: b.id } })).status, 200);
  assert.equal((await call(env, `/api/tasks/${b.id}/deps`, { method: 'POST', body: { blocked_by: c.id } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${c.id}`)).data.task.blocked, true);
  // History is recorded.
  const acts = (await call(env, `/api/tasks/${a.id}`)).data.activity.map((x) => x.action);
  assert.ok(acts.includes('created') && acts.includes('completed') && acts.includes('reopened') && acts.includes('moved'));
});

test('recurring tasks: completing makes the next one exactly once', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Weekly report', due_date: '2026-12-10', recurrence: { freq: 'weekly', interval: 1 }, tags: ['report'] });
  await call(env, `/api/tasks/${t.id}/checklist`, { method: 'POST', body: { text: 'Numbers' } });
  const r1 = (await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', body: { status: 'done' } })).data;
  assert.equal(r1.next.due_date, '2026-12-17');
  assert.deepEqual(r1.next.tags, ['report']);
  assert.equal(r1.next.checklist, 1);
  // Reopen and complete again: no second copy.
  await call(env, `/api/tasks/${t.id}/complete`, { method: 'POST', body: { done: false } });
  await call(env, `/api/tasks/${t.id}/complete`, { method: 'POST', body: { done: true } });
  const all = (await call(env, `/api/projects/${project}`)).data.tasks.filter((x) => x.title === 'Weekly report');
  assert.equal(all.length, 2);
});

test('comments, @mentions and the Inbox: bundled, no duplicates, never about yourself', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, OWNER, { project_id: project, title: 'Hero image', assignee: STAFF });
  const inbox = async (who) => (await call(env, '/api/inbox', { as: who })).data;
  let s = await inbox(STAFF);
  assert.equal(s.items.length, 1);
  assert.deepEqual(s.items[0].kinds, ['assigned']);
  assert.equal(s.items[0].action_needed, true);
  assert.equal((await inbox(OWNER)).items.length, 0, 'never about your own actions');
  // ADMIN comments mentioning STAFF; OWNER follows (creator) and gets "comment"; STAFF's row bundles the mention.
  const c = await call(env, `/api/tasks/${t.id}/comments`, { method: 'POST', as: ADMIN, body: { body: `@{${STAFF}} please check the crop` } });
  assert.equal(c.status, 201);
  assert.deepEqual(c.data.mentioned, [STAFF]);
  s = await inbox(STAFF);
  assert.equal(s.items.length, 1, 'one row per task');
  assert.deepEqual(s.items[0].kinds.sort(), ['assigned', 'mentioned']);
  assert.equal(s.items[0].events, 2);
  const o = await inbox(OWNER);
  assert.deepEqual(o.items[0].kinds, ['comment'], 'a follower gets the reply, not a mention');
  // Mentioning someone who can't see the project does nothing.
  await call(env, `/api/tasks/${t.id}/comments`, { method: 'POST', as: ADMIN, body: { body: `@{${OUTSIDER}} hi` } });
  assert.equal((await inbox(OUTSIDER)).items.length, 0);
  // Opening the task reads it; a new event then starts a new unread row.
  await call(env, `/api/tasks/${t.id}`, { as: STAFF });
  s = await inbox(STAFF);
  assert.equal(s.unread, 0);
  await call(env, `/api/tasks/${t.id}/comments`, { method: 'POST', as: OWNER, body: { body: 'Thanks!' } });
  s = await inbox(STAFF);
  assert.equal(s.unread, 1);
  assert.equal(s.items.length, 2);
  // Reactions toggle.
  await call(env, `/api/comments/${c.data.id}/reactions`, { method: 'POST', as: STAFF, body: { emoji: '👍', on: true } });
  await call(env, `/api/comments/${c.data.id}/reactions`, { method: 'POST', as: STAFF, body: { emoji: '👍', on: true } });
  let d = (await call(env, `/api/tasks/${t.id}`, { as: STAFF })).data;
  assert.deepEqual(d.comments[0].reactions['👍'], [STAFF]);
  await call(env, `/api/comments/${c.data.id}/reactions`, { method: 'POST', as: STAFF, body: { emoji: '👍', on: false } });
  d = (await call(env, `/api/tasks/${t.id}`, { as: STAFF })).data;
  assert.equal(d.comments[0].reactions['👍'], undefined);
  assert.equal((await call(env, `/api/comments/${c.data.id}/reactions`, { method: 'POST', as: STAFF, body: { emoji: '💩', on: true } })).status, 400);
  // Mark all read, archive.
  await call(env, '/api/inbox/read', { method: 'POST', as: STAFF, body: { all: true } });
  await call(env, '/api/inbox/archive', { method: 'POST', as: STAFF, body: { all_read: true } });
  assert.equal((await inbox(STAFF)).items.length, 0);
});

test('unblocked and completed alerts', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const first = await task(env, OWNER, { project_id: project, title: 'Copy', assignee: ADMIN });
  const next = await task(env, OWNER, { project_id: project, title: 'Design', assignee: STAFF });
  await call(env, `/api/tasks/${next.id}/deps`, { method: 'POST', as: OWNER, body: { blocked_by: first.id } });
  await call(env, '/api/inbox/read', { method: 'POST', as: STAFF, body: { all: true } });
  await call(env, `/api/tasks/${first.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'done' } });
  const s = (await call(env, '/api/inbox?filter=unread', { as: STAFF })).data;
  assert.deepEqual(s.items[0].kinds, ['unblocked']);
  const o = (await call(env, '/api/inbox', { as: OWNER })).data;
  assert.ok(o.items.some((i) => i.kinds.includes('completed')), 'the person who asked hears it is done');
});

test('emails: only action-needed, only if still unread after the delay, bundled, never in quiet hours; staging keeps an Outbox', async () => {
  const env = await makeEnv({ EMAIL_ENABLED: 'on', RESEND_API_KEY: 're_test' }); // secret-scan: allow
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response('{}', { status: 200 }); };
  try {
    const { project } = await world(env);
    await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { tz: 'UTC', quiet: false } });
    const t1 = await task(env, OWNER, { project_id: project, title: 'One', assignee: STAFF });
    const t2 = await task(env, OWNER, { project_id: project, title: 'Two', assignee: STAFF });
    const t3 = await task(env, OWNER, { project_id: project, title: 'Three', assignee: STAFF });
    await call(env, `/api/tasks/${t3.id}`, { as: STAFF }); // seen in the app: no email for it
    assert.equal(await sendPendingEmails(env, new Date()), 0, 'not before the delay');
    const later = new Date(Date.now() + 11 * 60000);
    assert.equal(await sendPendingEmails(env, later), 1, 'one email for the person');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.length, 1);
    assert.match(sent[0].body[0].subject, /2 tasks need you/);
    assert.ok(!sent[0].body[0].text.includes('Three'));
    assert.equal(await sendPendingEmails(env, later), 0, 'never twice');
    // Quiet hours: it waits.
    await call(env, '/api/prefs', { method: 'PUT', as: ADMIN, body: { tz: 'UTC', quiet: true, quiet_start: 0, quiet_end: 23 } });
    await task(env, OWNER, { project_id: project, title: 'Four', assignee: ADMIN });
    assert.equal(await sendPendingEmails(env, new Date('2099-01-01T12:00:00Z')), 0);
    void t1; void t2;
  } finally { globalThis.fetch = realFetch; }
  // Staging: never sent, kept in the Outbox.
  const st = await makeEnv({ STAGING: '1', EMAIL_ENABLED: 'off' });
  const w = await world(st);
  await call(st, '/api/prefs', { method: 'PUT', as: STAFF, body: { tz: 'UTC', quiet: false } });
  await task(st, OWNER, { project_id: w.project, title: 'Staging one', assignee: STAFF });
  await sendPendingEmails(st, new Date(Date.now() + 11 * 60000));
  const box = await st.DB.prepare('SELECT * FROM staging_outbox').all();
  assert.equal(box.results.length, 1);
});

test('due soon and overdue alerts: once per task and date', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { tz: 'UTC' } });
  const today = new Date().toISOString().slice(0, 10);
  const yest = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  await task(env, STAFF, { project_id: project, title: 'Due today', assignee: STAFF, due_date: today });
  await task(env, STAFF, { project_id: project, title: 'Late', assignee: STAFF, due_date: yest });
  await runJobs(env, {});
  await runJobs(env, {});
  const items = (await call(env, '/api/inbox', { as: STAFF })).data.items;
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.kinds[0]).sort(), ['due_soon', 'overdue']);
  assert.ok(items.every((i) => i.events === 1), 'no repeats');
});

test('My Tasks, filters and search only show what you can see', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await task(env, STAFF, { project_id: project, title: 'Mine in project', assign_to_me: true, due_date: '2026-12-10' });
  const own = await task(env, STAFF, { title: 'Personal errand', assign_to_me: true });
  const priv = (await call(env, '/api/projects', { method: 'POST', as: OWNER, body: { workspace_id: ws, name: 'Hidden', privacy: 'private' } })).data.id;
  await task(env, OWNER, { project_id: priv, title: 'Secret plan banana' });
  const my = (await call(env, '/api/my-tasks', { as: STAFF })).data;
  assert.deepEqual(my.tasks.map((t) => t.title).sort(), ['Mine in project', 'Personal errand']);
  assert.equal((await call(env, `/api/tasks/${own.id}`, { as: OWNER })).status, 404, 'a personal list is private, even to owners');
  assert.equal((await call(env, '/api/search?q=banana', { as: STAFF })).data.tasks.length, 0);
  assert.equal((await call(env, '/api/search?q=banana', { as: OWNER })).data.tasks.length, 1);
  await task(env, STAFF, { project_id: project, title: 'Flyer', tags: ['launch-week'] });
  assert.deepEqual((await call(env, '/api/search?q=%23launch', { as: STAFF })).data.tasks.map((t) => t.title), ['Flyer'], 'tags are hidden on cards, so search finds them');
  const q = (await call(env, '/api/tasks?assignee=me&due=overdue&today=2026-12-11', { as: STAFF })).data;
  assert.deepEqual(q.tasks.map((t) => t.title), ['Mine in project']);
  const f = await call(env, '/api/filters', { method: 'POST', as: STAFF, body: { name: 'Overdue', query: { due: 'overdue', evil: 'x' } } });
  assert.deepEqual(f.data.query, { due: 'overdue' });
  assert.equal((await call(env, '/api/filters', { as: OWNER })).data.filters.length, 0, 'saved filters are personal');
});

test('templates: built in and saved', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  const p = (await call(env, '/api/projects', { method: 'POST', as: STAFF, body: { workspace_id: ws, name: 'Spring', template: 'campaign', start_date: '2027-01-04' } })).data.id;
  const d = (await call(env, `/api/projects/${p}`)).data;
  assert.deepEqual(d.sections.map((s) => s.name), ['Plan', 'Create', 'Review', 'Launch', 'Measure']);
  assert.equal(d.project.board_by, 'section');
  assert.equal(d.tasks.find((t) => t.title === 'Launch').due_date, '2027-01-20');
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  assert.equal((await call(env, `/api/projects/${p}/template`, { method: 'POST', as: NEWBIE, body: {} })).status, 403, 'members can’t save templates (project admins can)');
  const saved = (await call(env, `/api/projects/${p}/template`, { method: 'POST', as: STAFF, body: { name: 'Our launch' } })).data;
  const list = (await call(env, `/api/templates?workspace=${ws}`)).data.templates;
  assert.ok(list.some((t) => t.id === saved.id && t.saved));
  const p2 = (await call(env, '/api/projects', { method: 'POST', as: STAFF, body: { workspace_id: ws, name: 'Summer', template: saved.id, start_date: '2027-06-07' } })).data.id;
  const d2 = (await call(env, `/api/projects/${p2}`)).data;
  assert.equal(d2.tasks.find((t) => t.title === 'Launch').due_date, '2027-06-23', 'dates move with the start date');
  assert.ok(!(await call(env, `/api/workspaces/${ws}`)).data.projects.some((x) => x.id === saved.id), 'templates aren’t listed as projects');
});

test('trash and archive: nothing is hard-deleted, everything restores', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Oops' });
  await task(env, STAFF, { parent_id: t.id, title: 'Child' });
  await call(env, `/api/tasks/${t.id}/trash`, { method: 'POST' });
  assert.equal((await call(env, `/api/projects/${project}`)).data.tasks.length, 0);
  const trash = (await call(env, `/api/workspaces/${ws}/trash`)).data;
  assert.deepEqual(trash.tasks.map((x) => x.title), ['Oops']);
  await call(env, `/api/tasks/${t.id}/restore`, { method: 'POST' });
  assert.equal((await call(env, `/api/projects/${project}`)).data.tasks.length, 2, 'the subtask comes back too');
  assert.equal((await call(env, `/api/projects/${project}/trash`, { method: 'POST', as: STAFF })).status, 403);
  await call(env, `/api/projects/${project}/trash`, { method: 'POST', as: OWNER });
  assert.equal((await call(env, `/api/projects/${project}`, { as: STAFF })).status, 404);
  await call(env, `/api/projects/${project}/restore`, { method: 'POST', as: OWNER });
  assert.equal((await call(env, `/api/projects/${project}`, { as: STAFF })).status, 200);
  const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM tasks').first();
  assert.equal(rows.n, 2);
});

test('attachments: private, served only to people who can see the task, never as script', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Files' });
  const up = await call(env, `/api/tasks/${t.id}/attachments`, { method: 'POST', raw: '<svg onload=alert(1)>', headers: { 'content-type': 'image/svg+xml', 'x-file-name': encodeURIComponent('logo.svg') } });
  assert.equal(up.status, 201);
  const got = await call(env, `/files/${up.data.id}`, { as: STAFF });
  assert.equal(got.status, 200);
  assert.equal(got.res.headers.get('content-type'), 'application/octet-stream', 'SVG downloads, never renders');
  assert.match(got.res.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await call(env, `/files/${up.data.id}`, { as: OUTSIDER })).status, 404);
  await call(env, `/api/attachments/${up.data.id}/trash`, { method: 'POST' });
  assert.equal((await call(env, `/files/${up.data.id}`, { as: STAFF })).status, 404);
  assert.ok(env.FILES.map.size === 1, 'the stored file is kept');
});

test('Ops: token-only health check; roles only for app owners, from Ops', async () => {
  const env = await makeEnv({ OPS_HEALTH_TOKEN: 'ops-token-for-tests-only-0123456789' });
  assert.equal((await call(env, '/api/ops/health', { as: null })).status, 401);
  const h = await call(env, '/api/ops/health', { as: null, headers: { 'x-ops-token': 'ops-token-for-tests-only-0123456789' } });
  assert.equal(h.status, 200);
  assert.deepEqual(Object.keys(h.data).sort(), ['db_ms', 'ok']);
  assert.equal((await call(env, '/api/ops/roles', { as: STAFF })).status, 403);
  const g = await call(env, '/api/ops/roles', { as: OWNER });
  assert.equal(g.data.portal, 'tasks');
  const ops = { origin: 'https://ops.overyondrdev.com' };
  assert.equal((await call(env, '/api/ops/roles', { method: 'PUT', as: OWNER, headers: ops, body: { email: ADMIN, role: 'admin' } })).status, 200);
  assert.equal((await call(env, '/api/me', { as: ADMIN })).data.app_role, 'admin');
  assert.equal((await call(env, '/api/ops/roles', { method: 'PUT', as: OWNER, headers: ops, body: { email: OWNER, role: null } })).status, 409);
});

test('integration seam: an approved request becomes one project, once', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  const body = { request_ref: 'MR-1042', title: 'Spring flyer', summary: 'A5 flyer for the spring push', requester: NEWBIE, assignee: STAFF, due_date: '2027-01-15', workspace_id: ws, url: 'https://requests.overyondrdev.com/r/1042' };
  const req = { origin: 'https://requests.overyondrdev.com' };
  const a = await call(env, '/api/integrations/requests', { method: 'POST', as: OWNER, headers: req, body });
  assert.equal(a.status, 201);
  assert.equal(a.data.created, true);
  const b = await call(env, '/api/integrations/requests', { method: 'POST', as: OWNER, headers: req, body });
  assert.equal(b.data.created, false);
  assert.equal(b.data.project_id, a.data.project_id);
  const d = (await call(env, `/api/projects/${a.data.project_id}`, { as: STAFF })).data;
  const deliver = d.tasks.find((t) => t.title === 'Deliver: Spring flyer');
  assert.equal(deliver.assignee, STAFF);
  assert.equal(deliver.due_date, '2027-01-15');
  assert.equal((await call(env, `/api/projects/${a.data.project_id}`, { as: NEWBIE })).status, 200, 'the requester can follow along');
  // Another origin on the same path is refused (CSRF), and guests can't create projects.
  assert.equal((await call(env, '/api/integrations/requests', { method: 'POST', as: OWNER, headers: { origin: 'https://ads.overyondrdev.com' }, body })).status, 403);
});

test('staging tools are a plain 404 in production; the reset refuses to run outside staging', async () => {
  const env = await makeEnv();
  assert.equal((await call(env, '/__staging/', { as: OWNER })).status, 404);
  assert.equal((await call(env, '/__staging/reset', { method: 'POST', as: OWNER })).status, 404);
  const { resetStaging } = await import('../src/staging.js');
  await assert.rejects(() => resetStaging(env), /not staging/);
  // On staging, the reset needs a CI key (or local development).
  const st = await makeEnv({ STAGING: '1' });
  assert.equal((await call(st, '/__staging/reset', { method: 'POST', as: OWNER })).status, 403);
  const local = await call({ ...st, DEV_EMAIL: OWNER }, '/__staging/reset', { method: 'POST', as: null, base: 'http://localhost:8787', body: {} });
  assert.equal(local.status, 200);
  assert.equal(local.data.sample.projects, 7);
  void BASE;
});
