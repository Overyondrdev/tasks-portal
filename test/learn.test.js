// Sizes and capacity learned from what really happened (owner, 31 Dec 2026; src/learn.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, call, makeEnv, OUTSIDER, OWNER, STAFF, task, world } from './helpers.js';
import { likeness, turnaround, words, pointsFor, forgetLearned } from '../src/learn.js';

test('pure: meaningful words, likeness, turnaround in working days, points at a person’s pace', () => {
  assert.deepEqual(words('Design the Spring 2027 flyer (v2)'), ['design', 'spring', 'flyer']);
  assert.ok(likeness('Design the spring flyer', 'Design the summer flyer') >= 0.5);
  assert.equal(likeness('Design the spring flyer', 'Book the venue'), 0);
  assert.equal(turnaround('2027-01-04', '2027-01-04'), 0.5, 'same day: half a day');
  assert.equal(turnaround('2027-01-04', '2027-01-06'), 2.5);
  assert.equal(turnaround('2027-01-15', '2027-01-19'), 1.5, 'the weekend and Martin Luther King Jr. Day don’t count');
  assert.equal(pointsFor(2, 10), 4);
  assert.equal(pointsFor(2, 5), 2, 'a slower pace: fewer points for the same days');
});

/** A finished task that took `days` working days (dates written directly: history, not today). */
function finishedTask(env, { id, title, who, start, done, effort = null }) {
  env.DB.sqlite.prepare(`UPDATE tasks SET assignee_email = ?, effort = ?, created_at = ?, completed_at = ?, status = 'done' WHERE id = ?`).run(who, effort, `${start}T09:00:00Z`, `${done}T17:00:00Z`, id);
  env.DB.sqlite.prepare("INSERT INTO activity (task_id, project_id, actor, action, detail, created_at) SELECT id, project_id, ?, 'changed', '{\"field\":\"status\",\"to\":\"doing\"}', ? FROM tasks WHERE id = ?").run(who, `${start}T09:30:00Z`, id);
}

test('repeat work: a new task gets the size similar finished work says, at its person’s pace; nobody is asked', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const now = new Date();
  const ago = (d) => new Date(now.getTime() - d * 864e5).toISOString().slice(0, 10);
  for (const [i, t] of ['Design the spring flyer', 'Design the fall flyer', 'Design the winter flyer'].entries()) {
    const made = await task(env, ADMIN, { project_id: project, title: t, assignee: STAFF });
    finishedTask(env, { id: made.id, title: t, who: STAFF, start: ago(40 - i * 10), done: ago(40 - i * 10 - 2) });
  }
  forgetLearned();
  const fresh = await task(env, ADMIN, { project_id: project, title: 'Design the summer flyer', assignee: STAFF });
  const row = env.DB.sqlite.prepare('SELECT effort, effort_source, effort_basis FROM tasks WHERE id = ?').get(fresh.id);
  assert.equal(row.effort_source, 'learned');
  assert.ok(row.effort >= 1);
  assert.match(row.effort_basis, /similar tasks: usually about/);
  // A size the person sets replaces the learned one.
  assert.equal((await call(env, `/api/tasks/${fresh.id}`, { method: 'PATCH', as: STAFF, body: { effort: 8 } })).status, 200);
  assert.equal(env.DB.sqlite.prepare('SELECT effort_source FROM tasks WHERE id = ?').get(fresh.id).effort_source, 'set');
  // Taking on a request for similar work: no size needed, the learned one is used.
  const asked = await task(env, STAFF, { project_id: project, title: 'Design the holiday flyer', assignee: OUTSIDER });
  const ask = env.DB.sqlite.prepare('SELECT id FROM task_asks WHERE task_id = ?').get(asked.id);
  const est = await call(env, `/api/estimate?task=${asked.id}&who=${encodeURIComponent(OUTSIDER)}`, { as: OUTSIDER });
  assert.ok(est.data.estimate && est.data.estimate.n === 3, JSON.stringify(est.data));
  const ok = await call(env, `/api/asks/${ask.id}`, { method: 'POST', as: OUTSIDER, body: { action: 'accept' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(env.DB.sqlite.prepare('SELECT effort_source FROM tasks WHERE id = ?').get(asked.id).effort_source, 'learned');
});

test('capacity: what a person really finishes in a week, once there are 4 weeks of history; a manager’s setting wins', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws } } });
  const now = Date.now();
  for (let w = 1; w <= 5; w++) {
    for (let k = 0; k < 2; k++) {
      const made = await task(env, ADMIN, { project_id: project, title: `Weekly report ${w}-${k}`, assignee: STAFF });
      const d = new Date(now - w * 7 * 864e5).toISOString().slice(0, 10);
      finishedTask(env, { id: made.id, who: STAFF, start: d, done: d, effort: 3 });
    }
  }
  forgetLearned();
  const p = (await call(env, `/api/plate?email=${encodeURIComponent(STAFF)}`, { as: ADMIN })).data;
  assert.equal(p.capacity_source, 'learned');
  assert.equal(p.capacity, 6, 'two 3-point tasks a week');
  await call(env, '/api/workload/capacity', { method: 'PUT', as: OWNER, body: { workspace: ws, email: STAFF, points: 12 } });
  const q = (await call(env, `/api/plate?email=${encodeURIComponent(STAFF)}`, { as: ADMIN })).data;
  assert.deepEqual([q.capacity, q.capacity_source], [12, 'set']);
});
