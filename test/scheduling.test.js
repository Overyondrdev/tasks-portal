// The owner's four rules of 19 Dec 2026 (src/scheduling.js, src/tasks.js shiftDependents, src/templates.js):
//   1. templates for marketing and product, customizable, laid out on a timeline with dependencies;
//   2. moving a deadline moves what waits for it (and subtasks);
//   3. My board's tasks are only ever its owner's (projects are where collaboration happens);
//   4. you assign and schedule only yourself, unassigned tasks and people who report to you.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, call, GUEST, makeEnv, OWNER, STAFF, task, world } from './helpers.js';
import { chainOf, reportsOf } from '../src/scheduling.js';
import { dayDelta } from '../src/tasks.js';
import { BUILT_IN, spanOf } from '../src/templates.js';

const patch = (env, path, as, body) => call(env, path, { method: 'PATCH', as, body });
const post = (env, path, as, body) => call(env, path, { method: 'POST', as, body });
const line = async (env, email, manager) => assert.equal((await call(env, '/api/reporting-lines', { method: 'PUT', as: OWNER, body: { email, manager } })).status, 200);

test('reporting lines: chains, reports, no loops; app owners and admins edit them, nobody else', async () => {
  const m = new Map([['b@x', 'a@x'], ['c@x', 'b@x'], ['d@x', 'b@x']]);
  assert.deepEqual(chainOf(m, 'c@x'), ['b@x', 'a@x']);
  assert.deepEqual(reportsOf(m, 'a@x'), ['b@x', 'c@x', 'd@x']);
  assert.deepEqual(reportsOf(m, 'c@x'), []);
  const env = await makeEnv();
  await world(env);
  assert.equal((await call(env, '/api/reporting-lines', { as: STAFF })).status, 403);
  assert.equal((await call(env, '/api/reporting-lines', { method: 'PUT', as: STAFF, body: { email: ADMIN, manager: STAFF } })).status, 403);
  await line(env, STAFF, ADMIN);
  const loop = await call(env, '/api/reporting-lines', { method: 'PUT', as: OWNER, body: { email: ADMIN, manager: STAFF } });
  assert.equal(loop.status, 400, 'no loops');
  const me = (await call(env, '/api/me', { as: ADMIN })).data;
  assert.deepEqual(me.reports, [STAFF]);
  assert.equal((await call(env, '/api/me', { as: STAFF })).data.my_managers[0], ADMIN);
});

test('rule 4: assign and schedule yourself, unassigned tasks and your reports; anyone else: ask their manager', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  await line(env, STAFF, ADMIN); // STAFF reports to ADMIN
  // STAFF can't give ADMIN work: the answer says so, with the manager (none on record) and the code for "Ask".
  const refused = await call(env, '/api/tasks', { method: 'POST', as: STAFF, body: { project_id: project, title: 'Logo', assignee: ADMIN } });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, 'not_your_report');
  // Unassigned tasks: any editor sets the dates.
  const t = await task(env, STAFF, { project_id: project, title: 'Logo', due_date: '2027-03-10' });
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { due_date: '2027-03-12' })).status, 200);
  // ADMIN (STAFF's manager) gives it to STAFF; STAFF can then move their own dates.
  assert.equal((await patch(env, `/api/tasks/${t.id}`, ADMIN, { assignee: STAFF })).status, 200);
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { due_date: '2027-03-14' })).status, 200);
  // A task of ADMIN's: STAFF may neither move its dates nor take it.
  const mine = await task(env, ADMIN, { project_id: project, title: 'Budget', assign_to_me: true, due_date: '2027-03-20' });
  const r1 = await patch(env, `/api/tasks/${mine.id}`, STAFF, { due_date: '2027-03-25' });
  assert.equal(r1.status, 403); assert.equal(r1.data.code, 'not_your_report'); assert.equal(r1.data.person, ADMIN);
  assert.equal((await patch(env, `/api/tasks/${mine.id}`, STAFF, { assignee: STAFF })).status, 403, 'can’t take it away');
  assert.equal((await patch(env, `/api/tasks/${mine.id}`, STAFF, { title: 'Budget v2' })).status, 200, 'other edits are fine');
  // The app owner can do all of it.
  assert.equal((await patch(env, `/api/tasks/${mine.id}`, OWNER, { due_date: '2027-03-26' })).status, 200);
  // A rule that would give someone work is checked when it's set up (it runs as Automation later).
  await call(env, `/api/projects/${project}/members`, { method: 'PUT', as: OWNER, body: { email: STAFF, role: 'admin' } });
  const sec = (await post(env, `/api/projects/${project}/sections`, STAFF, { name: 'Design' })).data;
  const rr = await call(env, `/api/projects/${project}/automations/section_assignee`, { method: 'PUT', as: STAFF, body: { enabled: true, config: { rules: [{ section_id: sec.id, assignee: ADMIN }] } } });
  assert.equal(rr.status, 403, JSON.stringify(rr.data));
});

test('ask their manager: an action-needed Inbox item to the person’s manager; refused when there is none', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Hero image', due_date: '2027-04-01' });
  assert.equal((await post(env, `/api/tasks/${t.id}/ask-manager`, STAFF, { email: GUEST })).status, 400, 'no manager on record');
  await line(env, GUEST, ADMIN);
  const r = await post(env, `/api/tasks/${t.id}/ask-manager`, STAFF, { email: GUEST, note: 'Could they take it?' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.manager, ADMIN);
  const inbox = (await call(env, '/api/inbox', { as: ADMIN })).data;
  const item = inbox.items.find((i) => i.task_id === t.id);
  assert.ok(item && item.kinds.includes('assign_request'), JSON.stringify(inbox.items));
  assert.equal(item.action_needed, true);
});

test('rule 2: moving a deadline moves what waits for it and its subtasks, by the same days; held tasks are told', async () => {
  assert.equal(dayDelta({ due_date: '2027-01-10' }, { due_date: '2027-01-13' }), 3);
  assert.equal(dayDelta({ due_date: null, start_date: '2027-01-10' }, { due_date: null, start_date: '2027-01-08' }), -2);
  assert.equal(dayDelta({ due_date: null }, { due_date: '2027-01-08' }), 0, 'gaining a date moves nothing');
  const env = await makeEnv();
  const { project } = await world(env);
  await line(env, STAFF, ADMIN);
  const a = await task(env, ADMIN, { project_id: project, title: 'Brief', start_date: '2027-01-04', due_date: '2027-01-06' });
  const b = await task(env, ADMIN, { project_id: project, title: 'Copy', start_date: '2027-01-07', due_date: '2027-01-11', assignee: STAFF });
  const c = await task(env, ADMIN, { project_id: project, title: 'Review', due_date: '2027-01-12' });
  const done = await task(env, ADMIN, { project_id: project, title: 'Old', due_date: '2027-01-09' });
  const sub = await task(env, ADMIN, { parent_id: a.id, title: 'Outline', due_date: '2027-01-05' });
  for (const [x, by] of [[b, a], [c, b], [done, a]]) assert.equal((await post(env, `/api/tasks/${x.id}/deps`, ADMIN, { blocked_by: by.id })).status, 200);
  await patch(env, `/api/tasks/${done.id}`, ADMIN, { status: 'done' });
  const r = await patch(env, `/api/tasks/${a.id}`, ADMIN, { start_date: '2027-01-07', due_date: '2027-01-09' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.shifted.days, 3);
  assert.deepEqual(r.data.shifted.moved.map((m) => m.title).sort(), ['Copy', 'Outline', 'Review']);
  const get = async (id) => (await call(env, `/api/tasks/${id}`, { as: ADMIN })).data.task;
  assert.equal((await get(b.id)).start_date, '2027-01-10'); assert.equal((await get(b.id)).due_date, '2027-01-14');
  assert.equal((await get(c.id)).due_date, '2027-01-15');
  assert.equal((await get(sub.id)).due_date, '2027-01-08');
  assert.equal((await get(done.id)).due_date, '2027-01-09', 'done tasks stay');
  // STAFF's own task (Copy) moved by STAFF's manager: STAFF hears about it.
  assert.ok((await call(env, '/api/inbox', { as: STAFF })).data.items.some((i) => i.task_id === b.id && i.kinds.includes('dates_moved')));
  // Someone who doesn't manage STAFF moves the brief: Copy is held (and STAFF is told), and the chain stops there.
  await call(env, `/api/workspaces/${(await call(env, `/api/projects/${project}`, { as: OWNER })).data.project.workspace_id}/members`, { method: 'PUT', as: OWNER, body: { email: GUEST, role: 'member' } });
  const r2 = await patch(env, `/api/tasks/${a.id}`, GUEST, { start_date: '2027-01-08', due_date: '2027-01-10' });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  assert.deepEqual(r2.data.shifted.held.map((h) => h.title), ['Copy']);
  assert.equal((await get(b.id)).due_date, '2027-01-14', 'held');
  assert.equal((await get(c.id)).due_date, '2027-01-15', 'after a held task, nothing moves');
  assert.ok((await call(env, '/api/inbox', { as: STAFF })).data.items.some((i) => i.task_id === b.id && i.kinds.includes('blocker_moved')));
  // shift: false moves only the task itself.
  const r3 = await patch(env, `/api/tasks/${a.id}`, ADMIN, { start_date: '2027-01-09', due_date: '2027-01-11', shift: false });
  assert.equal(r3.data.shifted, undefined);
});

test('rule 1: templates for marketing and product with timings and dependencies; plan back from a launch date; customize and reuse', async () => {
  const kinds = new Set(BUILT_IN.map((t) => t.kind));
  assert.ok(kinds.has('marketing') && kinds.has('product'));
  for (const t of BUILT_IN) {
    const keys = new Set(t.sections.flatMap((s) => s.tasks.map((x) => x.k)).filter(Boolean));
    for (const s of t.sections) for (const x of s.tasks) {
      for (const k of x.after || []) assert.ok(keys.has(k), `${t.id}: ${x.title} waits for unknown ${k}`);
      if (x.s != null && x.d != null) assert.ok(x.s <= x.d, `${t.id}: ${x.title} starts after it is due`);
    }
  }
  const env = await makeEnv();
  const { ws } = await world(env);
  const list = (await call(env, `/api/templates?workspace=${ws}`, { as: STAFF })).data.templates;
  const pl = list.find((t) => t.id === 'product-launch');
  assert.equal(pl.kind, 'product'); assert.ok(pl.steps.length > 5); assert.equal(pl.span, spanOf(BUILT_IN.find((t) => t.id === 'product-launch')));
  // Planned back from a launch date: the last day lands on it, the project opens on the Timeline, links come along.
  const p = (await post(env, '/api/projects', STAFF, { workspace_id: ws, name: 'Pouch 2 launch', template: 'product-launch', plan: 'end', end_date: '2027-06-30' })).data;
  const d = (await call(env, `/api/projects/${p.id}`, { as: STAFF })).data;
  assert.equal(d.project.default_view, 'timeline');
  assert.equal(d.tasks.map((t) => t.due_date).sort().pop(), '2027-06-30');
  assert.ok(d.deps.length >= 10, `dependencies: ${d.deps.length}`);
  // Customize: a template of our own from the built-in, edited, then used.
  const tpl = (await post(env, '/api/templates', STAFF, { workspace_id: ws, from: 'print', kind: 'marketing' })).data;
  assert.ok(tpl.id);
  const td = (await call(env, `/api/projects/${tpl.id}`, { as: STAFF })).data;
  assert.equal(td.project.is_template, true); assert.equal(td.project.template_kind, 'marketing');
  const extra = await task(env, STAFF, { project_id: tpl.id, title: 'Send to the sales team', section_id: td.sections[td.sections.length - 1].id, start_date: td.project.start_date, due_date: td.project.start_date });
  assert.ok(extra.id);
  const again = (await call(env, `/api/templates?workspace=${ws}`, { as: STAFF })).data.templates.find((t) => t.id === tpl.id);
  assert.equal(again.saved, true); assert.equal(again.kind, 'marketing'); assert.equal(again.tasks, td.tasks.length + 1);
  const used = (await post(env, '/api/projects', STAFF, { workspace_id: ws, name: 'Spring brochure', template: tpl.id, start_date: '2027-02-01' })).data;
  const ud = (await call(env, `/api/projects/${used.id}`, { as: STAFF })).data;
  assert.ok(ud.tasks.some((t) => t.title === 'Send to the sales team'));
  assert.equal(ud.deps.length, td.deps.length, 'its waits-for links come along');
  // Templates are not projects in the workspace list.
  assert.ok(!(await call(env, `/api/workspaces/${ws}`, { as: STAFF })).data.projects.some((x) => x.id === tpl.id));
});

test('rule 3: My board is its owner’s alone: no assigning, no collaborators, no asking from it', async () => {
  const env = await makeEnv();
  await world(env);
  const me = (await call(env, '/api/me', { as: STAFF })).data;
  const sec = (await call(env, `/api/projects/${me.board_id}`, { as: STAFF })).data.sections[0];
  const r = await call(env, '/api/tasks', { method: 'POST', as: STAFF, body: { project_id: me.board_id, section_id: sec.id, title: 'Mine', assignee: ADMIN } });
  assert.equal(r.status, 400);
  const t = await task(env, STAFF, { project_id: me.board_id, section_id: sec.id, title: 'Mine' });
  assert.equal(t.assignee, STAFF);
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { assignee: ADMIN })).status, 400);
  assert.equal((await post(env, `/api/tasks/${t.id}/followers`, STAFF, { add: [ADMIN] })).status, 400);
  assert.equal((await post(env, `/api/tasks/${t.id}/ask-manager`, STAFF, { email: ADMIN })).status, 400);
  assert.equal((await call(env, `/api/projects/${me.board_id}`, { as: ADMIN })).status, 404, 'nobody else even sees it');
});
