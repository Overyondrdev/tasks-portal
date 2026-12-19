// Phase 2 through the real Worker: linked items, custom fields (values, filters, templates), bulk edit and Undo,
// moving tasks between projects, automations (each preset, and the no-loop guard), status updates and the Portfolio,
// the workload view, the content calendar, Web Push subscriptions and bundling, AI help (cache, daily limit, off
// switch), the calendar feed and Slack request signing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, call, GUEST, makeEnv, NEWBIE, OUTSIDER, OWNER, STAFF, task, world } from './helpers.js';
import { runJobs } from '../src/jobs.js';
import { canFire, MAX_CHAIN, cleanConfig } from '../public/js/rules.js';
import { cleanFieldValue, matchFilter, cleanEffort, effortLabel } from '../public/js/fields.js';
import { computeLoad, moveTo, weekIndex, weeksFrom } from '../public/js/workload.js';
import { draftFrom } from '../src/status.js';
import { bundle, pushPending } from '../src/push.js';
import { toItems } from '../src/ai.js';
import { buildIcs, fold, icsText } from '../src/ical.js';
import { verifySlack } from '../src/slack.js';
import { forgetRules } from '../src/automations.js';
import { createHmac } from 'node:crypto';

const put = (env, path, as, body) => call(env, path, { method: 'PUT', as, body });
const post = (env, path, as, body = {}) => call(env, path, { method: 'POST', as, body });
const patch = (env, path, as, body) => call(env, path, { method: 'PATCH', as, body });
const rule = async (env, project, id, body) => {
  const r = await put(env, `/api/projects/${project}/automations/${id}`, OWNER, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  forgetRules();
};
const activity = async (env, id) => (await call(env, `/api/tasks/${id}`, { as: OWNER })).data.activity;

// ---------------------------------------------------------------- linked items

test('linked items: add, update idempotently, change status, remove (soft); edit rights; https overyondrdev only', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Spring flyer' });
  const link = { type: 'request', ref_id: 'MR-1042', url: 'https://requests.overyondrdev.com/r/MR-1042', title: 'Spring flyer', status: 'Approved' };
  const a = await post(env, `/api/tasks/${t.id}/links`, STAFF, link);
  assert.equal(a.status, 201);
  assert.equal(a.data.link.type, 'request');
  const again = await post(env, `/api/tasks/${t.id}/links`, STAFF, { ...link, status: 'In review' });
  assert.equal(again.status, 200, 'same type and ref_id updates');
  assert.equal(again.data.link.id, a.data.link.id);
  const d = (await call(env, `/api/tasks/${t.id}`)).data;
  assert.equal(d.links.length, 1);
  assert.equal(d.links[0].status, 'In review');
  assert.ok(d.activity.some((x) => x.action === 'link_status'));
  const proj = (await call(env, `/api/projects/${project}`)).data;
  assert.equal(proj.tasks.find((x) => x.id === t.id).links, 1, 'cards carry the link count');
  // Only https on overyondrdev.com; bad types refused.
  assert.equal((await post(env, `/api/tasks/${t.id}/links`, STAFF, { ...link, ref_id: 'x1', url: 'https://evil.example/x' })).status, 400);
  assert.equal((await post(env, `/api/tasks/${t.id}/links`, STAFF, { ...link, ref_id: 'x1', url: 'http://requests.overyondrdev.com/x' })).status, 400);
  assert.equal((await post(env, `/api/tasks/${t.id}/links`, STAFF, { ...link, type: 'Bad Type!' })).status, 400);
  // Viewers can't link; outsiders can't see.
  await put(env, `/api/projects/${project}/members`, OWNER, { email: GUEST, role: 'viewer' });
  assert.equal((await post(env, `/api/tasks/${t.id}/links`, GUEST, { ...link, ref_id: 'MR-2' })).status, 403);
  assert.equal((await post(env, `/api/tasks/${t.id}/links`, OUTSIDER, { ...link, ref_id: 'MR-2' })).status, 404);
  assert.equal((await patch(env, `/api/links/${a.data.link.id}`, STAFF, { status: 'Done' })).data.link.status, 'Done');
  assert.equal((await post(env, `/api/links/${a.data.link.id}/remove`, STAFF)).status, 200);
  assert.equal((await call(env, `/api/tasks/${t.id}`)).data.links.length, 0);
  const row = env.DB.sqlite.prepare('SELECT removed_at FROM task_links WHERE id = ?').get(a.data.link.id);
  assert.ok(row.removed_at, 'removed, not deleted');
  // Sending it again brings it back.
  assert.equal((await post(env, `/api/tasks/${t.id}/links`, STAFF, link)).data.link.id, a.data.link.id);
});

// ---------------------------------------------------------------- custom fields

test('custom fields: project admins define them, editors set values; values are checked; kept in templates', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  assert.equal((await post(env, `/api/projects/${project}/fields`, STAFF, { name: 'Stage', type: 'select', options: ['Draft', 'Final'] })).status, 403, 'members don’t define fields');
  const stage = (await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'Stage', type: 'select', options: ['Draft', 'Final'] })).data;
  const cost = (await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'Cost', type: 'number' })).data;
  const owner = (await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'Reviewer', type: 'person' })).data;
  const kick = (await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'Kick-off', type: 'date' })).data;
  const chans = (await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'Formats', type: 'multi', options: ['A4', 'Story', 'Banner'] })).data;
  assert.equal((await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'stage', type: 'text' })).status, 400, 'no duplicate names');
  const t = await task(env, STAFF, { project_id: project, title: 'Flyer', fields: { [stage.id]: 'Draft' } });
  assert.deepEqual(t.fields, { [stage.id]: 'Draft' });
  const r = await patch(env, `/api/tasks/${t.id}`, STAFF, { fields: { [cost.id]: '250', [owner.id]: ADMIN, [kick.id]: '2027-01-04', [chans.id]: ['A4', 'Story'] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.task.fields[cost.id], 250);
  assert.deepEqual(r.data.task.fields[chans.id], ['A4', 'Story']);
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { fields: { [stage.id]: 'Nope' } })).status, 400);
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { fields: { [owner.id]: 'someone@gmail.com' } })).status, 400);
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { fields: { nope: 'x' } })).status, 400);
  assert.ok((await activity(env, t.id)).some((a) => a.detail.field === 'custom' && a.detail.name === 'Cost'));
  // Clearing keeps the row (NULL), and the task no longer shows it.
  const cleared = (await patch(env, `/api/tasks/${t.id}`, STAFF, { fields: { [cost.id]: null } })).data.task;
  assert.equal(cleared.fields[cost.id], undefined);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM task_field_values WHERE task_id = ? AND field_id = ?').get(t.id, cost.id).n, 1);
  // A choice in use can't be removed; renaming works; archiving hides the field.
  assert.equal((await patch(env, `/api/fields/${stage.id}`, OWNER, { options: ['Final'] })).status, 400);
  assert.equal((await patch(env, `/api/fields/${stage.id}`, OWNER, { name: 'Step' })).data.name, 'Step');
  const pd = (await call(env, `/api/projects/${project}`)).data;
  assert.deepEqual(pd.fields.map((f) => f.name), ['Step', 'Cost', 'Reviewer', 'Kick-off', 'Formats']);
  // Templates keep the fields and the tasks' values (dates stay relative).
  const tpl = (await post(env, `/api/projects/${project}/template`, OWNER, { name: 'Flyer kit' })).data;
  const copy = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Summer flyer', template: tpl.id })).data;
  const cd = (await call(env, `/api/projects/${copy.id}`, { as: OWNER })).data;
  assert.deepEqual(cd.fields.map((f) => f.name), ['Step', 'Cost', 'Reviewer', 'Kick-off', 'Formats']);
  const ct = cd.tasks.find((x) => x.title === 'Flyer');
  const step = cd.fields.find((f) => f.name === 'Step');
  assert.equal(ct.fields[step.id], 'Draft');
  assert.ok(ct.fields[cd.fields.find((f) => f.name === 'Kick-off').id], 'date values come along');
  await patch(env, `/api/fields/${chans.id}`, OWNER, { archive: true });
  assert.ok(!(await call(env, `/api/projects/${project}`)).data.fields.some((f) => f.id === chans.id));
});

test('custom field values and filters (pure)', () => {
  const sel = { type: 'select', options: ['Draft', 'Final'] };
  const multi = { type: 'multi', options: ['A', 'B', 'C'] };
  assert.equal(cleanFieldValue(sel, 'Draft'), 'Draft');
  assert.equal(cleanFieldValue(sel, 'x'), undefined);
  assert.equal(cleanFieldValue(sel, ''), null);
  assert.deepEqual(cleanFieldValue(multi, ['A', 'A', 'B']), ['A', 'B']);
  assert.equal(cleanFieldValue({ type: 'number' }, '12.5'), 12.5);
  assert.equal(cleanFieldValue({ type: 'number' }, 'abc'), undefined);
  assert.equal(cleanFieldValue({ type: 'date' }, '2027-02-30'.slice(0, 10)), '2027-02-30', 'shape only; the Worker also checks the calendar');
  assert.equal(cleanFieldValue({ type: 'person' }, 'Cy.Staff@overyondr.com'), 'cy.staff@overyondr.com');
  assert.equal(cleanFieldValue({ type: 'person' }, 'a@gmail.com'), undefined);
  assert.ok(matchFilter({ type: 'number' }, 7, '>=5'));
  assert.ok(!matchFilter({ type: 'number' }, 4, '>=5'));
  assert.ok(matchFilter({ type: 'number' }, 5, '5'));
  assert.ok(matchFilter({ type: 'date' }, '2027-01-01', 'before:2027-02-01'));
  assert.ok(!matchFilter({ type: 'date' }, '2027-03-01', 'before:2027-02-01'));
  assert.ok(matchFilter(multi, ['A', 'C'], 'C'));
  assert.ok(matchFilter({ type: 'text' }, 'Blue banner', 'banner'));
  assert.ok(matchFilter({ type: 'person' }, 'cy.staff@overyondr.com', 'me', { me: 'cy.staff@overyondr.com' }));
  assert.ok(matchFilter(sel, null, '-'));
  assert.ok(!matchFilter(sel, null, '*'));
  assert.ok(matchFilter(sel, 'Draft', '*'));
  assert.ok(matchFilter(sel, null, ''), 'no filter matches all');
  assert.equal(cleanEffort('m'), 3);
  assert.equal(cleanEffort(13), 13);
  assert.equal(cleanEffort(-1), undefined);
  assert.equal(effortLabel(5), 'L · 5 pts');
});

// ---------------------------------------------------------------- bulk edit and Undo

test('bulk edit: each task through the usual rules, failures listed, Undo puts everything back', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  const sec = (await post(env, `/api/projects/${project}/sections`, OWNER, { name: 'Later' })).data;
  const stage = (await post(env, `/api/projects/${project}/fields`, OWNER, { name: 'Stage', type: 'select', options: ['Draft', 'Final'] })).data;
  const a = await task(env, STAFF, { project_id: project, title: 'A', tags: ['x'], due_date: '2027-01-01' });
  const b = await task(env, STAFF, { project_id: project, title: 'B', priority: 'high' });
  const other = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Private', privacy: 'private' })).data.id;
  const c = await task(env, OWNER, { project_id: other, title: 'C (STAFF can’t see it)' });
  // STAFF may give ADMIN work only if ADMIN reports to STAFF (src/scheduling.js).
  assert.equal((await call(env, '/api/reporting-lines', { method: 'PUT', as: OWNER, body: { email: ADMIN, manager: STAFF } })).status, 200);
  const r = await post(env, '/api/tasks/bulk', STAFF, { ids: [a.id, b.id, c.id], set: { assignee: ADMIN, due_date: '2027-02-02', status: 'doing', section_id: sec.id, tags_add: ['bulk'], tags_remove: ['x'], fields: { [stage.id]: 'Final' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.changed, 2);
  assert.equal(r.data.failed.length, 1, 'the task STAFF can’t see is listed, not changed');
  assert.ok(r.data.undo_id);
  const after = (await call(env, `/api/projects/${project}`)).data.tasks;
  for (const id of [a.id, b.id]) {
    const t = after.find((x) => x.id === id);
    assert.equal(t.assignee, ADMIN); assert.equal(t.due_date, '2027-02-02'); assert.equal(t.status, 'doing'); assert.equal(t.section_id, sec.id);
    assert.ok(t.tags.includes('bulk') && !t.tags.includes('x')); assert.equal(t.fields[stage.id], 'Final');
  }
  assert.equal((await post(env, `/api/bulk/${r.data.undo_id}/undo`, OWNER)).status, 404, 'only the person who did it can undo');
  const u = await post(env, `/api/bulk/${r.data.undo_id}/undo`, STAFF);
  assert.equal(u.status, 200, JSON.stringify(u.data));
  assert.equal(u.data.restored, 2);
  const back = (await call(env, `/api/projects/${project}`)).data.tasks;
  const ta = back.find((x) => x.id === a.id);
  assert.equal(ta.assignee, null); assert.equal(ta.due_date, '2027-01-01'); assert.equal(ta.status, 'todo'); assert.equal(ta.section_id, a.section_id);
  assert.deepEqual(ta.tags, ['x']); assert.equal(ta.fields[stage.id], undefined);
  assert.equal(back.find((x) => x.id === b.id).priority, 'high');
  assert.equal((await post(env, `/api/bulk/${r.data.undo_id}/undo`, STAFF)).status, 400, 'once');
  // Done + Undo reopens; trash + Undo restores; move to another project + Undo moves back.
  const d1 = await post(env, '/api/tasks/bulk', STAFF, { ids: [a.id], set: { status: 'done' } });
  assert.ok((await call(env, `/api/tasks/${a.id}`)).data.task.completed_at);
  await post(env, `/api/bulk/${d1.data.undo_id}/undo`, STAFF);
  assert.equal((await call(env, `/api/tasks/${a.id}`)).data.task.completed_at, null);
  const tr = await post(env, '/api/tasks/bulk', STAFF, { ids: [a.id, b.id], set: { trash: true } });
  assert.equal(tr.data.changed, 2);
  assert.equal((await call(env, `/api/projects/${project}`)).data.tasks.filter((x) => [a.id, b.id].includes(x.id)).length, 0);
  await post(env, `/api/bulk/${tr.data.undo_id}/undo`, STAFF);
  assert.equal((await call(env, `/api/projects/${project}`)).data.tasks.filter((x) => [a.id, b.id].includes(x.id)).length, 2);
  const p2 = (await post(env, '/api/projects', STAFF, { workspace_id: ws, name: 'Second' })).data.id;
  const mv = await post(env, '/api/tasks/bulk', STAFF, { ids: [a.id], set: { project_id: p2 } });
  assert.equal(mv.data.changed, 1);
  assert.equal((await call(env, `/api/tasks/${a.id}`)).data.project.id, p2);
  await post(env, `/api/bulk/${mv.data.undo_id}/undo`, STAFF);
  const home = (await call(env, `/api/tasks/${a.id}`)).data;
  assert.equal(home.project.id, project);
  assert.equal(home.task.section_id, a.section_id);
  assert.equal((await post(env, '/api/tasks/bulk', STAFF, { ids: [], set: { status: 'done' } })).status, 400);
  assert.equal((await post(env, '/api/tasks/bulk', STAFF, { ids: [a.id], set: {} })).status, 400);
});

test('moving a task between projects: subtasks come along; the assignee must see the new project', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Parent', assignee: STAFF });
  const s = await task(env, STAFF, { parent_id: t.id, title: 'Child' });
  const p2 = (await post(env, '/api/projects', STAFF, { workspace_id: ws, name: 'Two' })).data.id;
  assert.equal((await post(env, `/api/tasks/${s.id}/move`, STAFF, { project_id: p2 })).status, 400, 'subtasks move with the parent');
  const r = await post(env, `/api/tasks/${t.id}/move`, STAFF, { project_id: p2 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await call(env, `/api/tasks/${s.id}`)).data.project.id, p2);
  assert.ok((await activity(env, t.id)).some((a) => a.action === 'moved_project'));
  const priv = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Hidden', privacy: 'private' })).data.id;
  const u = await task(env, OWNER, { project_id: p2, title: 'Mo’s', assignee: STAFF });
  const no = await post(env, `/api/tasks/${u.id}/move`, OWNER, { project_id: priv });
  assert.equal(no.status, 400);
  assert.equal(no.data.code, 'assignee_no_access');
});

// ---------------------------------------------------------------- automations

test('automations: presets, defaults, admins only, and each event rule fires once with a history line', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const list = (await call(env, `/api/projects/${project}/automations`)).data;
  assert.equal(list.rules.length, 10);
  assert.deepEqual(list.rules.filter((r) => r.enabled).map((r) => r.id).sort(), ['done_notify', 'overdue_alert', 'unblocked_notify']);
  assert.equal(list.can_manage, false);
  assert.equal((await put(env, `/api/projects/${project}/automations/review_assign`, STAFF, { enabled: true, config: { approver: ADMIN } })).status, 403);
  assert.equal((await put(env, `/api/projects/${project}/automations/review_assign`, OWNER, { enabled: true })).status, 400, 'needs the approver');
  assert.equal((await put(env, `/api/projects/${project}/automations/nope`, OWNER, { enabled: true })).status, 400);
  await rule(env, project, 'review_assign', { enabled: true, config: { approver: ADMIN } });

  // Moved to Review → the approver; history says so; the approver hears it.
  const t = await task(env, STAFF, { project_id: project, title: 'Hero image', assignee: STAFF });
  const r = await patch(env, `/api/tasks/${t.id}`, STAFF, { status: 'review' });
  assert.equal(r.data.task.assignee, ADMIN);
  const auto = (await activity(env, t.id)).find((a) => a.action === 'auto');
  assert.equal(auto.detail.rule, 'review_assign');
  assert.equal(auto.actor, 'automation');
  assert.ok((await call(env, '/api/inbox', { as: ADMIN })).data.items.some((i) => i.task_id === t.id && i.kinds.includes('assigned')));

  // All subtasks done → the parent moves to Review → (chain) the approver gets it. One step each, no repeats.
  await rule(env, project, 'subtasks_review', { enabled: true });
  const parent = await task(env, STAFF, { project_id: project, title: 'Brochure', assignee: STAFF });
  const s1 = await task(env, STAFF, { parent_id: parent.id, title: 'Copy' });
  const s2 = await task(env, STAFF, { parent_id: parent.id, title: 'Design' });
  await post(env, `/api/tasks/${s1.id}/complete`, STAFF, { done: true });
  assert.equal((await call(env, `/api/tasks/${parent.id}`)).data.task.status, 'todo', 'not until all are done');
  await post(env, `/api/tasks/${s2.id}/complete`, STAFF, { done: true });
  const pd = (await call(env, `/api/tasks/${parent.id}`)).data;
  assert.equal(pd.task.status, 'review');
  assert.equal(pd.task.assignee, ADMIN, 'the review rule ran after the subtask rule');
  const rules = pd.activity.filter((a) => a.action === 'auto').map((a) => a.detail.rule);
  assert.deepEqual(rules.sort(), ['review_assign', 'subtasks_review']);

  // Checklist all ticked → Review.
  await rule(env, project, 'review_assign', { enabled: false });
  await rule(env, project, 'checklist_review', { enabled: true });
  const c = await task(env, STAFF, { project_id: project, title: 'Booth' });
  const i1 = (await post(env, `/api/tasks/${c.id}/checklist`, STAFF, { text: 'Banner' })).data;
  const many = (await post(env, `/api/tasks/${c.id}/checklist`, STAFF, { items: ['Cards', 'Flyers'] })).data.items;
  for (const it of [i1, ...many]) await patch(env, `/api/checklist/${it.id}`, STAFF, { done: true });
  assert.equal((await call(env, `/api/tasks/${c.id}`)).data.task.status, 'review');

  // New tasks in a section → a set person; otherwise the person who added them.
  const sec = (await post(env, `/api/projects/${project}/sections`, OWNER, { name: 'Design' })).data;
  await rule(env, project, 'section_assignee', { enabled: true, config: { rules: [{ section_id: sec.id, assignee: STAFF }, { section_id: 'gone', assignee: ADMIN }] } });
  assert.equal((await call(env, `/api/projects/${project}/automations`)).data.rules.find((x) => x.id === 'section_assignee').config.rules.length, 1, 'unknown sections dropped');
  await rule(env, project, 'assign_creator', { enabled: true });
  assert.equal((await task(env, OWNER, { project_id: project, title: 'Logo', section_id: sec.id })).assignee, STAFF);
  assert.equal((await task(env, ADMIN, { project_id: project, title: 'Elsewhere' })).assignee, ADMIN);
  assert.equal((await call(env, '/api/reporting-lines', { method: 'PUT', as: OWNER, body: { email: STAFF, manager: ADMIN } })).status, 200);
  assert.equal((await task(env, ADMIN, { project_id: project, title: 'Given', assignee: STAFF })).assignee, STAFF, 'an assignee set by hand wins');
});

test('automations never loop: the chain guard (pure) and rules that would re-trigger each other', async () => {
  assert.ok(canFire([], 'review_assign'));
  assert.ok(!canFire(['review_assign'], 'review_assign'), 'never twice in one chain');
  assert.ok(!canFire(Array.from({ length: MAX_CHAIN }, (_, i) => `r${i}`), 'review_assign'), 'chains stop');
  assert.deepEqual(cleanConfig('weekly_tasks', { weekday: 9, tasks: [{ title: ' Plan ' }, { title: '' }] }), { weekday: 1, tasks: [{ title: 'Plan', assignee: null }] });
  // Checklist done → Review → approver; the approver change (an update) must not set off the checklist rule again,
  // and completing a subtask whose parent is already in Review does nothing.
  const env = await makeEnv();
  const { project } = await world(env);
  await rule(env, project, 'review_assign', { enabled: true, config: { approver: ADMIN } });
  await rule(env, project, 'checklist_review', { enabled: true });
  await rule(env, project, 'subtasks_review', { enabled: true });
  const t = await task(env, STAFF, { project_id: project, title: 'Loop?' });
  const s = await task(env, STAFF, { parent_id: t.id, title: 'Sub' });
  const it = (await post(env, `/api/tasks/${t.id}/checklist`, STAFF, { text: 'One' })).data;
  await patch(env, `/api/checklist/${it.id}`, STAFF, { done: true });
  await post(env, `/api/tasks/${s.id}/complete`, STAFF, { done: true });
  const acts = (await activity(env, t.id)).filter((a) => a.action === 'auto');
  assert.deepEqual(acts.map((a) => a.detail.rule).sort(), ['checklist_review', 'review_assign'], 'each rule once');
  const n = env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM activity WHERE task_id = ? AND action = 'auto'").get(t.id).n;
  assert.equal(n, 2);
});

test('automations: alert rules (done, unblocked, overdue) switch the built-in alerts per project', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  // done_notify with followers.
  await rule(env, project, 'done_notify', { enabled: true, config: { followers: true } });
  const t = await task(env, OWNER, { project_id: project, title: 'Ask', assignee: STAFF });
  await post(env, `/api/tasks/${t.id}/followers`, OWNER, { add: [ADMIN] });
  await post(env, `/api/tasks/${t.id}/complete`, STAFF, { done: true });
  assert.ok((await call(env, '/api/inbox', { as: OWNER })).data.items.some((i) => i.task_id === t.id && i.kinds.includes('completed')));
  assert.ok((await call(env, '/api/inbox', { as: ADMIN })).data.items.some((i) => i.task_id === t.id && i.kinds.includes('completed')), 'followers too');
  // Off: nobody hears it.
  await rule(env, project, 'done_notify', { enabled: false });
  const t2 = await task(env, OWNER, { project_id: project, title: 'Ask 2', assignee: STAFF });
  await post(env, `/api/tasks/${t2.id}/complete`, STAFF, { done: true });
  assert.ok(!(await call(env, '/api/inbox', { as: OWNER })).data.items.some((i) => i.task_id === t2.id && i.kinds.includes('completed')));
  // unblocked off.
  await rule(env, project, 'unblocked_notify', { enabled: false });
  const w = await task(env, OWNER, { project_id: project, title: 'Waits', assignee: ADMIN });
  const b = await task(env, OWNER, { project_id: project, title: 'Blocker', assignee: STAFF });
  await post(env, `/api/tasks/${w.id}/deps`, OWNER, { blocked_by: b.id });
  await post(env, `/api/tasks/${b.id}/complete`, STAFF, { done: true });
  assert.ok(!(await call(env, '/api/inbox', { as: ADMIN })).data.items.some((i) => i.task_id === w.id && i.kinds.includes('unblocked')));
  // overdue with the project owner; off → none.
  await patch(env, `/api/projects/${project}`, OWNER, { owner: OWNER });
  await rule(env, project, 'overdue_alert', { enabled: true, config: { owner: true } });
  const late = await task(env, OWNER, { project_id: project, title: 'Late', assignee: STAFF, due_date: '2026-12-01' });
  await runJobs(env, { waitUntil() {} }, new Date('2026-12-02T18:00:00Z'));
  assert.ok((await call(env, '/api/inbox', { as: STAFF })).data.items.some((i) => i.task_id === late.id && i.kinds.includes('overdue')));
  assert.ok((await call(env, '/api/inbox', { as: OWNER })).data.items.some((i) => i.task_id === late.id && i.kinds.includes('overdue')), 'and the owner');
  await rule(env, project, 'overdue_alert', { enabled: false });
  const late2 = await task(env, OWNER, { project_id: project, title: 'Late 2', assignee: STAFF, due_date: '2026-12-01' });
  await runJobs(env, { waitUntil() {} }, new Date('2026-12-02T18:30:00Z'));
  assert.ok(!(await call(env, '/api/inbox', { as: STAFF })).data.items.some((i) => i.task_id === late2.id && i.kinds.includes('overdue')));
});

test('automations on a schedule: weekly tasks once per date; start date → Doing once', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  await patch(env, `/api/projects/${project}`, OWNER, { owner: OWNER });
  await put(env, '/api/prefs', OWNER, { tz: 'UTC' });
  // 2026-12-14 is a Monday.
  await rule(env, project, 'weekly_tasks', { enabled: true, config: { weekday: 1, tasks: [{ title: 'Weekly social plan', assignee: STAFF }, { title: 'Report', assignee: OUTSIDER }] } });
  const ctx = { waitUntil() {} };
  await runJobs(env, ctx, new Date('2026-12-13T12:00:00Z'));
  const count = () => env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND title IN ('Weekly social plan', 'Report')").get(project).n;
  assert.equal(count(), 0, 'not on Sunday');
  await runJobs(env, ctx, new Date('2026-12-14T09:00:00Z'));
  await runJobs(env, ctx, new Date('2026-12-14T15:00:00Z'));
  assert.equal(count(), 2, 'once on Monday');
  const made = env.DB.sqlite.prepare("SELECT assignee_email, due_date FROM tasks WHERE title = 'Report'").get();
  assert.equal(made.assignee_email, null, 'someone who can’t see the project isn’t assigned');
  assert.equal(made.due_date, '2026-12-14');
  await rule(env, project, 'start_doing', { enabled: true });
  const t = await task(env, STAFF, { project_id: project, title: 'Starts', start_date: '2026-12-14', due_date: '2026-12-18' });
  await runJobs(env, ctx, new Date('2026-12-14T16:00:00Z'));
  assert.equal((await call(env, `/api/tasks/${t.id}`)).data.task.status, 'doing');
  await patch(env, `/api/tasks/${t.id}`, STAFF, { status: 'todo' });
  await runJobs(env, ctx, new Date('2026-12-14T17:00:00Z'));
  assert.equal((await call(env, `/api/tasks/${t.id}`)).data.task.status, 'todo', 'moving it back sticks');
});

// ---------------------------------------------------------------- status updates and the Portfolio

test('status updates: post, draft from the week’s activity (facts only), Portfolio, reminder on the chosen day', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  const done = await task(env, STAFF, { project_id: project, title: 'Brief written' });
  await post(env, `/api/tasks/${done.id}/complete`, STAFF, { done: true });
  await task(env, STAFF, { project_id: project, title: 'Late thing', due_date: '2026-12-01', priority: 'high' });
  await task(env, STAFF, { project_id: project, title: 'Next thing', due_date: '2099-01-01' });
  const draft = (await post(env, `/api/projects/${project}/updates/draft`, STAFF, {})).data;
  assert.match(draft.note, /Done this week \(1\): “Brief written”/);
  assert.match(draft.note, /Overdue \(1\): “Late thing/);
  assert.equal(draft.status, 'off_track', 'a high-priority task is late');
  assert.equal((await post(env, `/api/projects/${project}/updates`, GUEST, { status: 'on_track', note: 'x' })).status, 404);
  assert.equal((await post(env, `/api/projects/${project}/updates`, STAFF, { status: 'nope' })).status, 400);
  const u = (await post(env, `/api/projects/${project}/updates`, STAFF, { status: 'at_risk', note: 'Waiting on legal.' })).data;
  assert.equal((await call(env, `/api/projects/${project}/updates`)).data.updates[0].id, u.id);
  assert.equal((await patch(env, `/api/updates/${u.id}`, ADMIN, { note: 'x' })).status, 200, 'workspace admins manage the project');
  assert.equal((await patch(env, `/api/updates/${u.id}`, NEWBIE, { note: 'x' })).status, 404);
  const pf = (await call(env, `/api/portfolio?workspace=${ws}&today=2026-12-10`)).data;
  const row = pf.projects.find((p) => p.id === project);
  assert.equal(row.latest.status, 'at_risk');
  assert.equal(row.progress.done, 1);
  assert.equal(row.overdue, 1);
  assert.equal(row.next_due, '2099-01-01');
  // Reminder: Thursday 10 Dec 2026; the owner's chosen day = 4.
  const p2 = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Quiet project' })).data.id;
  await patch(env, `/api/projects/${p2}`, OWNER, { status_day: 4, owner: OWNER });
  await put(env, '/api/prefs', OWNER, { tz: 'UTC' });
  await runJobs(env, { waitUntil() {} }, new Date('2026-12-10T07:00:00Z'));
  const items = () => call(env, '/api/inbox', { as: OWNER }).then((r) => r.data.items.filter((i) => i.kinds.includes('status_due')));
  assert.equal((await items()).length, 0, 'not before 9 am');
  await runJobs(env, { waitUntil() {} }, new Date('2026-12-10T10:00:00Z'));
  await runJobs(env, { waitUntil() {} }, new Date('2026-12-10T16:00:00Z'));
  const got = await items();
  assert.equal(got.length, 1, 'once');
  assert.equal(got[0].project_id, p2);
  assert.equal(got[0].task_id, null);
  assert.equal(got[0].action_needed, false, 'never emailed');
  // A project with a fresh update gets no reminder.
  await patch(env, `/api/projects/${project}`, OWNER, { status_day: 4, owner: OWNER });
  await runJobs(env, { waitUntil() {} }, new Date('2026-12-10T17:00:00Z'));
  assert.ok(!(await items()).some((i) => i.project_id === project));
});

test('status draft (pure): counts and names only what happened', () => {
  const d = draftFrom({ done: ['A', 'B', 'C', 'D'], added: 2, review: [], overdue: [], next: [{ title: 'E', due: '2026-12-12' }], comments: 1 }, '2026-12-10');
  assert.equal(d.status, 'on_track');
  assert.match(d.note, /“A”, “B”, “C” and 1 more/);
  assert.match(d.note, /2 new tasks added/);
  assert.match(d.note, /1 comment on tasks/);
  assert.equal(draftFrom({ done: [], added: 0, review: [], overdue: [{ title: 'x', due: '2026-12-01' }], next: [], comments: 0 }, '2026-12-10').status, 'at_risk');
});

// ---------------------------------------------------------------- workload

test('workload maths (pure): weeks, overdue counts now, unsized work counts 1, capacity', () => {
  const weeks = weeksFrom('2026-12-10');
  assert.equal(weeks[0].start, '2026-12-07');
  assert.equal(weeks[3].end, '2027-01-03');
  assert.equal(weekIndex('2026-11-01', weeks), 0, 'overdue = this week');
  assert.equal(weekIndex('2026-12-15', weeks), 1);
  assert.equal(weekIndex('2027-02-01', weeks), null);
  const L = computeLoad([
    { id: 'a', assignee: 'x', due_date: '2026-12-09', effort: 5 },
    { id: 'b', assignee: 'x', due_date: '2026-12-01', effort: 8 },
    { id: 'c', assignee: 'x', due_date: '2026-12-16', effort: null },
    { id: 'd', assignee: 'x', due_date: null },
    { id: 'e', assignee: 'y', due_date: '2026-12-10', completed_at: '2026-12-10' },
    { id: 'f', assignee: null, due_date: '2026-12-10' },
  ], { today: '2026-12-10', people: ['y'], capacity: { default: 10, people: { y: 4 } } });
  const x = L.rows.find((r) => r.email === 'x');
  assert.deepEqual([x.weeks[0].count, x.weeks[0].points, x.weeks[0].sized], [2, 13, 2]);
  assert.deepEqual([x.weeks[1].count, x.weeks[1].points], [1, 1]);
  assert.equal(x.undated, 1);
  assert.deepEqual(x.over, [true, false, false, false]);
  const y = L.rows.find((r) => r.email === 'y');
  assert.equal(y.capacity, 4);
  assert.equal(y.weeks[0].count, 0, 'done work doesn’t count');
  assert.deepEqual(moveTo({ assignee: 'x', due_date: '2026-12-09' }, { assignee: 'y', fromWeek: 0, toWeek: 1 }), { assignee: 'y', due_date: '2026-12-16' });
  assert.deepEqual(moveTo({ assignee: 'x', due_date: '2026-12-09' }, { assignee: 'y', fromWeek: 0, toWeek: 0 }), { assignee: 'y' });
});

test('workload: managers see the team, members see themselves and their projects; capacity by managers', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await patch(env, `/api/projects/${project}`, OWNER, { vertical: 'education' });
  await call(env, '/api/people/seen', { method: 'POST', as: OWNER, body: { people: [{ email: STAFF, name: 'Cy Staff', team: 'Content' }, { email: ADMIN, name: 'Ben Admin', team: 'Design' }] } });
  await task(env, OWNER, { project_id: project, title: 'Big', assignee: STAFF, due_date: '2026-12-10', effort: 'XL' });
  await task(env, OWNER, { project_id: project, title: 'Small', assignee: STAFF, due_date: '2026-12-11', effort: 'L' });
  await task(env, OWNER, { project_id: project, title: 'Ben’s', assignee: ADMIN, due_date: '2026-12-18' });
  const other = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Other' })).data.id;
  await task(env, OWNER, { project_id: other, title: 'Not Dee’s business', assignee: ADMIN, due_date: '2026-12-10' });
  const mgr = (await call(env, `/api/workload?workspace=${ws}&today=2026-12-10`, { as: ADMIN })).data;
  assert.equal(mgr.scope, 'team');
  const cy = mgr.rows.find((r) => r.email === STAFF);
  assert.equal(cy.weeks[0].points, 13);
  assert.equal(cy.over[0], true);
  assert.equal(cy.team, 'Content');
  assert.ok(mgr.rows.some((r) => r.email === OWNER), 'everyone in the team, with or without work');
  assert.deepEqual(mgr.teams, ['Content', 'Design']);
  assert.deepEqual((await call(env, `/api/workload?workspace=${ws}&today=2026-12-10&team=Design`, { as: ADMIN })).data.rows.map((r) => r.email), [ADMIN]);
  assert.equal((await call(env, `/api/workload?workspace=${ws}&today=2026-12-10&vertical=education`, { as: ADMIN })).data.rows.find((r) => r.email === ADMIN).weeks[0].count, 0, 'the other project has no vertical');
  assert.equal((await call(env, `/api/workload?workspace=${ws}&today=2026-12-10&project=${other}`, { as: ADMIN })).data.rows.find((r) => r.email === STAFF).weeks[0].count, 0);
  // A member who works in one project sees themselves and the people in it, not the other project.
  await put(env, `/api/workspaces/${ws}/members`, OWNER, { email: NEWBIE, role: 'member' });
  await task(env, OWNER, { project_id: project, title: 'Dee’s', assignee: NEWBIE, due_date: '2026-12-10' });
  const mem = (await call(env, `/api/workload?workspace=${ws}&today=2026-12-10`, { as: NEWBIE })).data;
  assert.equal(mem.scope, 'mine');
  assert.equal(mem.rows[0].email, NEWBIE, 'you first');
  assert.equal(mem.rows.find((r) => r.email === ADMIN).weeks[0].count, 0, 'Ben’s work in the other project isn’t shown');
  assert.equal(mem.rows.find((r) => r.email === ADMIN).weeks[1].count, 1);
  assert.equal((await put(env, '/api/workload/capacity', NEWBIE, { workspace: ws, points: 20 })).status, 403);
  assert.equal((await put(env, '/api/workload/capacity', ADMIN, { workspace: ws, email: STAFF, points: 20 })).status, 200);
  assert.equal((await call(env, `/api/workload?workspace=${ws}&today=2026-12-10`, { as: ADMIN })).data.rows.find((r) => r.email === STAFF).over[0], false);
  assert.equal((await call(env, `/api/workload?workspace=${ws}`, { as: OUTSIDER })).status, 404);
  // A private project lists who can take its tasks, so "Move to" never offers someone the Worker would refuse.
  const secret = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Secret', privacy: 'private' })).data.id;
  await task(env, OWNER, { project_id: secret, title: 'Hush', assignee: OWNER, due_date: '2026-12-10' });
  const wl = (await call(env, `/api/workload?workspace=${ws}&today=2026-12-10`, { as: OWNER })).data;
  const sp = wl.projects.find((p) => p.id === secret);
  assert.ok(Array.isArray(sp.only) && sp.only.includes(OWNER), 'the private project says who can take its tasks');
  assert.ok(!sp.only.includes(STAFF), 'a member who isn’t in the private project can’t');
  assert.equal(wl.projects.find((p) => p.id === project).only, undefined, 'workspace projects: anyone in the team');
});

test('content calendar: due and go-live dates across every project you can see', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await patch(env, `/api/projects/${project}`, OWNER, { region: 'emea', vertical: 'commercial' });
  const a = await task(env, STAFF, { project_id: project, title: 'Newsletter', publish_date: '2026-12-15', channel: 'email' });
  await task(env, STAFF, { project_id: project, title: 'Out of range', due_date: '2027-06-01' });
  const priv = (await post(env, '/api/projects', OWNER, { workspace_id: ws, name: 'Secret', privacy: 'private' })).data.id;
  await task(env, OWNER, { project_id: priv, title: 'Hidden', due_date: '2026-12-15' });
  assert.equal((await patch(env, `/api/tasks/${a.id}`, STAFF, { channel: 'fax' })).status, 400);
  const cal = (await call(env, `/api/calendar?workspace=${ws}&from=2026-12-01&to=2026-12-31`, { as: STAFF })).data;
  assert.deepEqual(cal.tasks.map((t) => t.title), ['Newsletter']);
  assert.equal(cal.tasks[0].channel, 'email');
  const p = cal.projects.find((x) => x.id === project);
  assert.deepEqual([p.region, p.vertical], ['emea', 'commercial']);
  assert.equal((await call(env, `/api/calendar?from=2026-01-01&to=2026-12-31`, { as: STAFF })).status, 400, 'at most 100 days');
});

// ---------------------------------------------------------------- Web Push

test('push: off without keys; subscriptions checked; bundled, after a minute, never in quiet hours, gone = revoked', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', keys.privateKey);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const env = await makeEnv();
  const { project } = await world(env);
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: { p256dh: Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url'), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') } };
  assert.equal((await post(env, '/api/push/subscribe', STAFF, sub)).status, 400, 'off until the keys exist');
  env.VAPID_PUBLIC_KEY = Buffer.from(raw).toString('base64url');
  env.VAPID_PRIVATE_KEY = jwk.d;
  assert.equal((await call(env, '/api/push', { as: STAFF })).data.key, env.VAPID_PUBLIC_KEY);
  assert.equal((await post(env, '/api/push/subscribe', STAFF, { ...sub, endpoint: 'https://evil.example/push' })).status, 400, 'only known push services');
  assert.equal((await post(env, '/api/push/subscribe', STAFF, sub)).status, 200);
  await put(env, '/api/prefs', STAFF, { push: true, tz: 'UTC', quiet_start: 22, quiet_end: 6 });
  const t1 = await task(env, OWNER, { project_id: project, title: 'Approve banner', assignee: STAFF });
  const t2 = await task(env, OWNER, { project_id: project, title: 'Check copy', assignee: STAFF });
  await task(env, OWNER, { project_id: project, title: 'FYI only' }); // nothing for STAFF
  const sent = [];
  const fetcher = async (url, init) => { sent.push({ url, init }); return new Response(null, { status: 201 }); };
  const at = (iso) => new Date(iso);
  const now = Date.now();
  assert.equal(await pushPending(env, new Date(now + 10000), { fetcher }), 0, 'not within the first minute');
  env.DB.sqlite.prepare("UPDATE notifications SET updated_at = '2026-12-10T22:30:00.000Z'").run();
  assert.equal(await pushPending(env, at('2026-12-10T22:35:00Z'), { fetcher }), 0, 'quiet hours: waits');
  assert.equal(await pushPending(env, at('2026-12-11T06:05:00Z'), { fetcher }), 1, 'one bundled push');
  assert.equal(sent.length, 1);
  const h = sent[0].init.headers;
  assert.equal(h['content-encoding'], 'aes128gcm');
  assert.match(h.authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
  assert.equal(await pushPending(env, at('2026-12-11T06:10:00Z'), { fetcher }), 0, 'never twice');
  assert.deepEqual(bundle([{ task_id: t1.id, task_title: 'A', kinds: ['assigned'], actor_name: 'Ada' }]), { title: 'A', body: 'Ada assigned you', url: `/t/${t1.id}`, tag: `task-${t1.id}` });
  assert.equal(bundle([{ task_title: 'A', kinds: [] }, { task_title: 'B', kinds: [] }, { task_title: 'C', kinds: [] }]).body, '“A”, “B” and 1 more');
  // Read in the app first → no push. Gone (410) → the subscription is revoked.
  const t3 = await task(env, OWNER, { project_id: project, title: 'Third', assignee: STAFF });
  await call(env, `/api/tasks/${t3.id}`, { as: STAFF });
  env.DB.sqlite.prepare("UPDATE notifications SET updated_at = '2026-12-11T09:00:00.000Z' WHERE task_id = ?").run(t3.id);
  assert.equal(await pushPending(env, at('2026-12-11T09:05:00Z'), { fetcher }), 0);
  const t4 = await task(env, OWNER, { project_id: project, title: 'Fourth', assignee: STAFF });
  env.DB.sqlite.prepare("UPDATE notifications SET updated_at = '2026-12-11T09:00:00.000Z' WHERE task_id = ?").run(t4.id);
  await pushPending(env, at('2026-12-11T09:05:00Z'), { fetcher: async () => new Response(null, { status: 410 }) });
  assert.equal((await call(env, '/api/push', { as: STAFF })).data.browsers, 0);
  void t2;
});

// ---------------------------------------------------------------- AI help

test('AI help: preview only, cached per input, daily limit, owners can turn it off; no AI → a clear message', async () => {
  let calls = 0;
  const AI = { async run(model, { messages }) { calls++; assert.match(messages[0].content, /Never add names/); return { response: '- Write the headline\n- Pick two photos\n- Send to legal\n' }; } };
  const env = await makeEnv({ AI });
  const { project } = await world(env);
  const t = await task(env, STAFF, { project_id: project, title: 'Spring email', description: 'Email to schools about the spring offer. Needs a headline, two photos and a legal check before Friday.' });
  const thin = await task(env, STAFF, { project_id: project, title: 'Thin', description: 'tbd' });
  assert.equal((await post(env, '/api/ai/checklist', STAFF, { task_id: thin.id })).status, 400);
  const r = await post(env, '/api/ai/checklist', STAFF, { task_id: t.id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.items, ['Write the headline', 'Pick two photos', 'Send to legal']);
  assert.equal(r.data.ai_draft, true);
  assert.equal((await call(env, `/api/tasks/${t.id}`)).data.checklist.length, 0, 'nothing changes until accepted');
  const again = await post(env, '/api/ai/checklist', STAFF, { task_id: t.id });
  assert.equal(again.data.cached, true);
  assert.equal(calls, 1, 'cached per input');
  await call(env, '/api/app-settings', { method: 'PUT', as: OWNER, body: { ai_daily_limit: 2 } });
  assert.equal((await call(env, '/api/app-settings', { method: 'PUT', as: STAFF, body: { ai_enabled: false } })).status, 403);
  await patch(env, `/api/tasks/${t.id}`, STAFF, { description: 'Email to schools about the spring offer. Headline, photos, legal check. Changed.' });
  assert.equal((await post(env, '/api/ai/checklist', STAFF, { task_id: t.id })).status, 200);
  await patch(env, `/api/tasks/${t.id}`, STAFF, { description: 'Email to schools about the spring offer. Headline, photos, legal check. Changed again.' });
  assert.equal((await post(env, '/api/ai/checklist', STAFF, { task_id: t.id })).status, 429, 'the daily limit (cache hits are free)');
  assert.equal((await post(env, '/api/ai/checklist', ADMIN, { task_id: t.id })).status, 200, 'per person');
  // Thread summary needs a real thread; catch-up with few changes is just the list (no AI).
  assert.equal((await post(env, '/api/ai/thread', STAFF, { task_id: t.id })).status, 400);
  for (const body of ['Draft is up', 'Looks good', 'Legal says yes', 'Sending Friday']) await post(env, `/api/tasks/${t.id}/comments`, ADMIN, { body });
  const sum = await post(env, '/api/ai/thread', OWNER, { task_id: t.id });
  assert.equal(sum.status, 200);
  assert.ok(sum.data.summary.length);
  const before = calls;
  const cu = await post(env, '/api/ai/catch-up', OWNER, { project_id: project, since: '2026-01-01T00:00:00Z' });
  assert.equal(cu.status, 200);
  assert.ok(cu.data.changes.length >= 1);
  assert.ok(cu.data.changes.every((l) => !l.includes(OWNER)), 'never your own changes');
  void before;
  await call(env, '/api/app-settings', { method: 'PUT', as: OWNER, body: { ai_enabled: false } });
  assert.equal((await post(env, '/api/ai/checklist', ADMIN, { task_id: t.id })).status, 403);
  assert.equal((await call(env, '/api/me', { as: STAFF })).data.features.ai, false);
  const none = await makeEnv();
  const w2 = await world(none);
  const t2 = await task(none, STAFF, { project_id: w2.project, title: 'x', description: 'A long enough brief to try with no AI binding at all.' });
  assert.equal((await post(none, '/api/ai/checklist', STAFF, { task_id: t2.id })).status, 503);
  assert.deepEqual(toItems('Here is your checklist:\n1. One\n2) Two\n* **Three**\n'), ['One', 'Two', 'Three']);
});

// ---------------------------------------------------------------- calendar feed and Slack

test('calendar feed: off until an owner turns it on; secret link; only your open tasks; revocable', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  await task(env, OWNER, { project_id: project, title: 'Launch, big; day', assignee: STAFF, due_date: '2026-12-20', publish_date: '2026-12-21', channel: 'social' });
  await task(env, OWNER, { project_id: project, title: 'Not mine', assignee: ADMIN, due_date: '2026-12-20' });
  assert.equal((await post(env, '/api/calendar-feed', STAFF)).status, 400);
  await call(env, '/api/app-settings', { method: 'PUT', as: OWNER, body: { ical_enabled: true } });
  const { url } = (await post(env, '/api/calendar-feed', STAFF)).data;
  const path = new URL(url).pathname;
  const r = await call(env, path, { as: null });
  assert.equal(r.status, 200);
  assert.match(r.res.headers.get('content-type'), /text\/calendar/);
  assert.match(r.text, /SUMMARY:Launch\\, big\\; day/);
  assert.match(r.text, /DTSTART;VALUE=DATE:20261220/);
  assert.match(r.text, /SUMMARY:Goes live \(Social\): Launch/);
  assert.doesNotMatch(r.text, /Not mine/);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM cal_feeds WHERE hash = ?').get(path.slice(5, -4)).n, 0, 'only the hash is stored');
  const second = (await post(env, '/api/calendar-feed', STAFF)).data.url;
  assert.equal((await call(env, path, { as: null })).status, 404, 'a new link revokes the old');
  await post(env, '/api/calendar-feed/revoke', STAFF);
  assert.equal((await call(env, new URL(second).pathname, { as: null })).status, 404);
  assert.equal((await call(env, '/cal/short.ics', { as: null })).status, 302, 'not a feed path: the sign-in');
  assert.equal(icsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.ok(fold('X'.repeat(200)).split('\r\n ').every((l) => l.length <= 75));
  assert.match(buildIcs(env, []), /^BEGIN:VCALENDAR\r\n/);
});

test('Slack: 404 until connected and switched on; requests must be signed by Slack, recent, exact', async () => {
  const env = await makeEnv();
  const form = 'command=%2Ftask&text=help&user_id=U1';
  const slackCall = (headers, body = form) => call(env, '/slack/commands', { method: 'POST', as: null, raw: body, csrf: false, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });
  assert.equal((await slackCall({})).status, 404);
  env.SLACK_SIGNING_SECRET = 'test-signing-secret-not-real';
  env.SLACK_BOT_TOKEN = 'test-bot-token-not-real';
  assert.equal((await slackCall({})).status, 404, 'still off until an owner turns it on');
  await call(env, '/api/app-settings', { method: 'PUT', as: OWNER, body: { slack_enabled: true } });
  const sign = (ts, body) => `v0=${createHmac('sha256', env.SLACK_SIGNING_SECRET).update(`v0:${ts}:${body}`).digest('hex')}`;
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await slackCall({ 'x-slack-request-timestamp': String(ts), 'x-slack-signature': 'v0=' + '0'.repeat(64) })).status, 401);
  assert.equal((await slackCall({ 'x-slack-request-timestamp': String(ts - 600), 'x-slack-signature': sign(ts - 600, form) })).status, 401, 'too old');
  const ok = await slackCall({ 'x-slack-request-timestamp': String(ts), 'x-slack-signature': sign(ts, form) });
  assert.equal(ok.status, 200);
  assert.match(ok.data.text, /\/task/);
  const h = new Headers({ 'x-slack-request-timestamp': String(ts), 'x-slack-signature': sign(ts, form) });
  assert.equal(await verifySlack(env, h, `${form}&x=1`), false, 'any change to the body fails');
  assert.equal((await call(env, '/api/me', { as: STAFF })).data.features.slack, true);
});
