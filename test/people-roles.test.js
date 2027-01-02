// A task's people by role (owner, 2 Jan 2027): contributors are the people doing the work; the requester and approvers are
// shown; anyone on the task can add followers from anywhere at Yondr, who watch (see it and its updates) and change nothing.
// The test lines (test/helpers.js LINES): OWNER > ADMIN > STAFF > NEWBIE > GUEST; OUTSIDER has no manager.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, call, makeEnv, NEWBIE, OUTSIDER, OWNER, STAFF, task, world } from './helpers.js';

const post = (env, path, as, body = {}) => call(env, path, { method: 'POST', as, body });
const FAR = 'val.viewer@overyondr.com'; // someone at Yondr on no project at all

test('followers: anyone at Yondr can be added; they see the task read only and change nothing', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, ADMIN, { project_id: project, title: 'Spring campaign plan', assignee: STAFF });
  assert.equal((await call(env, `/api/tasks/${t.id}`, { as: FAR })).status, 404, 'not on the project: nothing to see yet');
  const r = await post(env, `/api/tasks/${t.id}/followers`, STAFF, { add: [FAR], role: 'follower' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const seen = await call(env, `/api/tasks/${t.id}`, { as: FAR });
  assert.equal(seen.status, 200);
  assert.equal(seen.data.watching_only, true);
  assert.ok(seen.data.people.followers.some((p) => p.email === FAR));
  // Watching only: no edits, no comments.
  assert.notEqual((await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: FAR, body: { title: 'Mine now' } })).status, 200);
  assert.notEqual((await post(env, `/api/tasks/${t.id}/comments`, FAR, { body: 'Hi' })).status, 201);
  // A follower can add another follower, and can stop following; only people working on it remove others.
  assert.equal((await post(env, `/api/tasks/${t.id}/followers`, FAR, { add: [OUTSIDER], role: 'follower' })).status, 200);
  assert.equal((await post(env, `/api/tasks/${t.id}/followers`, FAR, { remove: [OUTSIDER] })).status, 403);
  assert.equal((await post(env, `/api/tasks/${t.id}/followers`, FAR, { follow: false })).status, 200);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { as: FAR })).status, 404, 'stopped following: out of sight again');
  // The new follower heard about it in their Inbox.
  assert.ok(env.DB.sqlite.prepare("SELECT 1 FROM notifications WHERE recipient = ? AND kinds LIKE '%following%'").get(OUTSIDER));
});

test('contributors: the assignee and people doing the work; outside your line it is a request to help', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, ADMIN, { project_id: project, title: 'Board pack', assignee: STAFF });
  // In ADMIN's line (skip levels count): a contributor straight away.
  assert.equal((await post(env, `/api/tasks/${t.id}/followers`, ADMIN, { add: [NEWBIE], role: 'contributor' })).status, 200);
  let d = (await call(env, `/api/tasks/${t.id}`, { as: ADMIN })).data;
  assert.deepEqual(d.people.contributors.map((p) => [p.email, !!p.assignee]), [[STAFF, true], [NEWBIE, false]]);
  // Outside the line: a request to help, not a contributor until they accept.
  const r = await post(env, `/api/tasks/${t.id}/followers`, STAFF, { add: [OUTSIDER], role: 'contributor' });
  assert.deepEqual(r.data.asked, [OUTSIDER]);
  d = (await call(env, `/api/tasks/${t.id}`, { as: STAFF })).data;
  assert.ok(!d.people.contributors.some((p) => p.email === OUTSIDER));
  const ask = env.DB.sqlite.prepare("SELECT * FROM task_asks WHERE kind = 'help'").get();
  assert.equal(ask.to_email, OUTSIDER);
  const ok = await post(env, `/api/asks/${ask.id}`, OUTSIDER, { action: 'accept' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  d = (await call(env, `/api/tasks/${t.id}`, { as: STAFF })).data;
  assert.ok(d.people.contributors.some((p) => p.email === OUTSIDER), 'accepted: now a contributor');
  assert.equal(d.task.assignee, STAFF, 'helping never takes the task over');
  // Only people working on the task add contributors.
  assert.equal((await post(env, `/api/tasks/${t.id}/followers`, 'val.viewer@overyondr.com', { add: ['val.viewer@overyondr.com'], role: 'contributor' })).status, 404);
});

test('requester and approver: from the Marketing Request, else whoever asked for it; neither is a follower too', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Review the press release', assignee: ADMIN });
  const ask = env.DB.sqlite.prepare("SELECT * FROM task_asks WHERE kind = 'task'").get();
  await post(env, `/api/asks/${ask.id}`, ADMIN, { action: 'accept', effort: 2 });
  const d = (await call(env, `/api/tasks/${t.id}`, { as: ADMIN })).data;
  assert.equal(d.people.requester.email, STAFF, 'who asked for it');
  assert.deepEqual(d.people.approvers, []);
  assert.ok(!d.people.followers.some((p) => p.email === STAFF), 'shown once, as the requester');
  // A Marketing Requests project: its requester and approver.
  env.DB.sqlite.prepare(`INSERT INTO request_links (link_id, project_id, request_ref, request_url, type_id, type_name, deliver_task_id, brief, files, requester, approver, assignees, due_date, created_at, updated_at)
    VALUES ('lk1', ?, 'MR-1', 'https://x', 'flyer', 'Flyer', NULL, '{}', '[]', ?, ?, '[]', NULL, '2027-01-01', '2027-01-01')`).run(project, NEWBIE, OWNER);
  const d2 = (await call(env, `/api/tasks/${t.id}`, { as: ADMIN })).data;
  assert.equal(d2.people.requester.email, NEWBIE);
  assert.deepEqual(d2.people.approvers.map((p) => p.email), [OWNER]);
});
