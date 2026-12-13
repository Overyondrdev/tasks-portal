// The Yondr home's hub API (src/hub.js): only through the binding-only `Hub` entrypoint, as the person, with the
// app's own visibility rules.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hub } from '../src/index.js';
import { dueWords, zone } from '../src/hub.js';
import { todayIn, addDays } from '../public/js/dates.js';
import { BASE, call, makeEnv, OUTSIDER, OWNER, session, STAFF, task, world } from './helpers.js';

async function hub(env, path, as) {
  const headers = as ? { cookie: `yondr_session=${await session(as)}` } : {};
  const res = await Hub.fetch(new Request(BASE + path, { headers }), env);
  return { status: res.status, cache: res.headers.get('cache-control'), data: await res.json() };
}

test('the public host answers 404 on /api/hub/*, even signed in', async () => {
  const env = await makeEnv();
  for (const p of ['/api/hub/summary', '/api/hub/search?q=x', '/api/hub/']) assert.equal((await call(env, p, { as: STAFF })).status, 404);
});

test('the Hub entrypoint: two GET paths only; signed out is 401', async () => {
  const env = await makeEnv();
  assert.equal((await hub(env, '/api/me', STAFF)).status, 404);
  assert.equal((await hub(env, '/api/hub/summary')).status, 401);
  const post = await Hub.fetch(new Request(BASE + '/api/hub/summary', { method: 'POST', headers: { cookie: `yondr_session=${await session(STAFF)}` } }), env);
  assert.equal(post.status, 404);
});

test('due today and overdue tasks need the person; the week is grouped by day; an outsider sees nothing', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const today = todayIn('UTC');
  const late = await task(env, OWNER, { project_id: project, title: 'Write the email copy', assignee: STAFF, due_date: addDays(today, -1) });
  const now = await task(env, OWNER, { project_id: project, title: 'Booth sign-off', assignee: STAFF, due_date: today });
  const later = await task(env, OWNER, { project_id: project, title: 'Banner', assignee: STAFF, due_date: addDays(today, 3) });

  const s = await hub(env, '/api/hub/summary', STAFF);
  assert.equal(s.status, 200);
  assert.match(s.cache, /no-store/);
  assert.equal(s.data.portal, 'tasks');
  assert.equal(s.data.role, 'member');
  // Being assigned is an unread "needs you" Inbox item for all three; once the Inbox is read, only what is due remains.
  assert.deepEqual(s.data.needs_you.map((n) => n.kind), ['inbox', 'inbox', 'inbox']);
  await call(env, '/api/inbox/read', { method: 'POST', as: STAFF, body: { all: true } });
  const r = await hub(env, '/api/hub/summary', STAFF);
  assert.deepEqual(r.data.needs_you.map((n) => [n.id, n.kind]), [[late.id, 'task_due'], [now.id, 'task_due']]);
  assert.match(r.data.needs_you[0].label, /overdue/);
  assert.ok(s.data.needs_you.every((n) => n.stage === 'tasks'));
  assert.equal(s.data.needs_you.find((n) => n.id === late.id).url, `${BASE}/t/${late.id}`);
  assert.equal(s.data.week.length, 7);
  assert.deepEqual(s.data.week[3].items.map((t) => t.title), ['Banner']);
  assert.equal(s.data.counts.overdue, 1);
  assert.equal(s.data.counts.due_today, 1);
  assert.equal(s.data.pulse, null); // members get no portfolio pulse

  const o = await hub(env, '/api/hub/summary', OWNER);
  assert.ok(o.data.pulse && o.data.pulse.projects >= 1 && o.data.pulse.overdue >= 1);

  const x = await hub(env, '/api/hub/summary', OUTSIDER);
  assert.equal(x.data.role, null);
  assert.deepEqual(x.data.needs_you, []);
  assert.deepEqual(x.data.mine, []);
  assert.ok(!JSON.stringify(x.data).includes('email copy'));
});

test('search: projects and tasks the person may see, at most 8', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  await task(env, OWNER, { project_id: project, title: 'Launch email copy', assignee: STAFF });
  const s = await hub(env, '/api/hub/search?q=launch', STAFF);
  assert.deepEqual(s.data.results.map((r) => r.type), ['project', 'task']);
  assert.match(s.data.results[0].url, new RegExp(`/p/${project}/board$`));
  assert.deepEqual((await hub(env, '/api/hub/search?q=launch', OUTSIDER)).data.results, []);
  assert.deepEqual((await hub(env, '/api/hub/search?q=l', STAFF)).data.results, []);
});

test('time zones and due words (pure)', () => {
  assert.equal(zone('America/Chicago'), 'America/Chicago');
  assert.equal(zone('Not/AZone'), 'UTC');
  assert.equal(zone(''), 'UTC');
  assert.equal(dueWords('2026-12-10', '2026-12-13'), 'overdue');
  assert.equal(dueWords('2026-12-13', '2026-12-13'), 'due today');
  assert.equal(dueWords('2026-12-14', '2026-12-13'), 'due tomorrow');
  assert.equal(dueWords('2026-12-16', '2026-12-13'), 'due Wed');
});
