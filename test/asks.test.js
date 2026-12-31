// Ask, don't assign; hand off the baton (owner, 31 Dec 2026; src/asks.js, src/lines.js, src/workflows.js).
// The test lines (test/helpers.js LINES): OWNER > ADMIN > STAFF > NEWBIE > GUEST; OUTSIDER has no manager.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, call, GUEST, makeEnv, NEWBIE, OUTSIDER, OWNER, STAFF, task, world } from './helpers.js';
import { RequestsLink } from '../src/index.js';
import { canDirect, chainAbove } from '../src/lines.js';
import { decide } from '../src/asks.js';

const post = (env, path, as, body = {}) => call(env, path, { method: 'POST', as, body });
const patch = (env, path, as, body) => call(env, path, { method: 'PATCH', as, body });
const asks = (env) => env.DB.sqlite.prepare('SELECT * FROM task_asks ORDER BY created_at').all();
const row = (env, id) => env.DB.sqlite.prepare('SELECT * FROM tasks WHERE id = ?').get(id);

test('the rule (pure): only people above someone in their line may give them work; skip levels count', () => {
  const map = new Map([[ADMIN, { manager: OWNER }], [STAFF, { manager: ADMIN }], [NEWBIE, { manager: STAFF }]]);
  assert.deepEqual(chainAbove(map, NEWBIE), [STAFF, ADMIN, OWNER]);
  assert.ok(canDirect(map, OWNER, NEWBIE), 'skip level');
  assert.ok(!canDirect(map, NEWBIE, STAFF), 'never up');
  assert.ok(!canDirect(map, STAFF, OUTSIDER), 'not across');
  assert.equal(decide(map, { email: STAFF }, NEWBIE), 'assign');
  assert.equal(decide(map, { email: STAFF }, ADMIN), 'ask');
  assert.equal(decide(map, { email: STAFF }, STAFF), 'self');
  assert.equal(decide(new Map(), { email: STAFF }, NEWBIE), 'ask', 'no reporting line known: a request (the safe thing)');
  assert.equal(decide(new Map(), { exempt: true }, NEWBIE), 'assign', 'Marketing Requests steps are the go-ahead');
});

test('down the line it is theirs; anyone else gets a request, due on the date their workload gives', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const mine = await task(env, ADMIN, { project_id: project, title: 'Board pack', assignee: STAFF, due_date: '2027-02-01' });
  assert.equal(mine.assignee, STAFF, 'STAFF reports to ADMIN: assigned');
  assert.equal(mine.due_date, '2027-02-01');

  const t = await task(env, STAFF, { project_id: project, title: 'Review the press release', assignee: ADMIN, due_date: '2027-01-20' });
  assert.equal(t.assignee, null, 'ADMIN is STAFF’s manager: a request, not an assignment');
  assert.equal(t.due_date, null, 'their date is the one they agree');
  const [a] = asks(env);
  assert.deepEqual([a.kind, a.from_email, a.to_email, a.due_date, a.status], ['task', STAFF, ADMIN, '2027-01-20', 'pending']);
  // It's an ask: emailed right away under the email rule.
  assert.ok(env.DB.sqlite.prepare("SELECT 1 FROM email_queue WHERE recipient = ? AND event = 'task_request'").get(ADMIN));
  const panel = (await call(env, `/api/tasks/${t.id}`, { as: ADMIN })).data;
  assert.equal(panel.asks.length, 1);
  // Only the person asked (or someone above them) answers; the asker can't accept for them.
  assert.equal((await post(env, `/api/asks/${a.id}`, STAFF, { action: 'accept' })).status, 403);
  assert.equal((await post(env, `/api/asks/${a.id}`, NEWBIE, { action: 'accept' })).status, 404, 'not theirs to see');
  // Their date is the one their workload gives (src/fit.js), never a date someone picks.
  assert.ok(a.plan_due, 'the request knows when they can really finish');
  // The expert sizes it when they take it; without a size there's no date.
  const unsized = await post(env, `/api/asks/${a.id}`, ADMIN, { action: 'accept' });
  assert.equal(unsized.status, 400);
  assert.equal(unsized.data.code, 'size_needed');
  const ok = await post(env, `/api/asks/${a.id}`, ADMIN, { action: 'accept', effort: 3, due_date: '2030-01-01' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(row(env, t.id).assignee_email, ADMIN);
  assert.equal(row(env, t.id).effort, 3, 'their size');
  assert.equal(row(env, t.id).due_date, ok.data.due_date, 'due on the system’s date');
  assert.notEqual(row(env, t.id).due_date, '2030-01-01', 'a date someone sends is ignored');
  assert.equal(asks(env)[0].status, 'accepted');
  assert.ok(env.DB.sqlite.prepare("SELECT resolved_at FROM email_queue WHERE recipient = ? AND event = 'task_request'").get(ADMIN).resolved_at, 'its email and reminders stop');
  assert.equal((await post(env, `/api/asks/${a.id}`, ADMIN, { action: 'decline', reason: 'x' })).status, 400, 'answered once');
});

test('nobody picks dates on someone else’s work: they come from workload; a manager can still set them', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  const t = await task(env, ADMIN, { project_id: project, title: 'Brochure', assignee: STAFF, due_date: '2027-03-01' });
  const r = await patch(env, `/api/tasks/${t.id}`, NEWBIE, { due_date: '2027-02-20' });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'dates_by_workload');
  assert.equal((await patch(env, `/api/tasks/${t.id}`, NEWBIE, { title: 'Brochure (A5)' })).status, 200, 'other changes are fine');
  assert.equal(row(env, t.id).due_date, '2027-03-01');
  assert.equal((await patch(env, `/api/tasks/${t.id}`, OWNER, { due_date: '2027-02-25' })).data.task.due_date, '2027-02-25', 'above them in their line');
  assert.equal((await post(env, `/api/tasks/${t.id}/ask-date`, STAFF, { due_date: '2027-03-10' })).status, 404, 'no “can’t make it”: the workload check finds that first');
  const off = await patch(env, `/api/tasks/${t.id}`, NEWBIE, { assignee: null });
  assert.equal(off.status, 400);
  assert.equal(off.data.code, 'not_yours');
});

test('hand off the baton: decline with a reason, pass it on, withdraw (never suggest a date)', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  const one = await task(env, STAFF, { project_id: project, title: 'One', assignee: OUTSIDER, due_date: '2027-01-10' });
  const a1 = asks(env).find((a) => a.task_id === one.id);
  assert.equal((await post(env, `/api/asks/${a1.id}`, OUTSIDER, { action: 'decline' })).status, 400, 'a reason is needed');
  assert.equal((await post(env, `/api/asks/${a1.id}`, OUTSIDER, { action: 'decline', reason: 'Not my area' })).status, 200);
  assert.equal(row(env, one.id).assignee_email, null);

  assert.equal((await post(env, `/api/asks/${a1.id}`, OUTSIDER, { action: 'suggest', due_date: '2027-01-17' })).status, 400, 'no suggesting dates');

  // Passed on by someone who manages the next person: theirs straight away.
  const three = await task(env, NEWBIE, { project_id: project, title: 'Three', assignee: ADMIN, due_date: '2027-01-12' });
  const a3 = asks(env).find((a) => a.task_id === three.id);
  const passed = await post(env, `/api/asks/${a3.id}`, ADMIN, { action: 'pass', to: STAFF });
  assert.equal(passed.data.assigned, STAFF);
  assert.equal(row(env, three.id).assignee_email, STAFF);
  // Passed across: a new request from the original asker.
  const four = await task(env, STAFF, { project_id: project, title: 'Four', assignee: OUTSIDER });
  const a4 = asks(env).find((a) => a.task_id === four.id);
  const across = await post(env, `/api/asks/${a4.id}`, OUTSIDER, { action: 'pass', to: ADMIN });
  const next = asks(env).find((a) => a.id === across.data.ask);
  assert.deepEqual([next.from_email, next.to_email, next.passed_from], [STAFF, ADMIN, a4.id]);
  assert.equal((await post(env, `/api/asks/${next.id}`, STAFF, { action: 'withdraw' })).data.status, 'withdrawn');
});

test('managers see the requests sent to their team and answer for them', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  const t = await task(env, NEWBIE, { project_id: project, title: 'Ask Ben', assignee: ADMIN });
  const list = (await call(env, '/api/asks', { as: OWNER })).data;
  assert.ok(list.manages >= 1);
  assert.equal(list.team.length, 1, 'OWNER sees what was asked of ADMIN');
  assert.equal(list.team[0].task.title, 'Ask Ben');
  assert.equal((await call(env, '/api/asks', { as: STAFF })).data.team.length, 0, 'not above ADMIN');
  const r = await post(env, `/api/asks/${list.team[0].id}`, OWNER, { action: 'decline', reason: 'Ben is on the launch this week' });
  assert.equal(r.status, 200);
  assert.equal(asks(env).find((a) => a.task_id === t.id).answered_by, OWNER);
});

test('a My board card becomes a workflow when you invite or ask people; anyone can join; the owner can remove', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  const card = await task(env, STAFF, { title: 'Spring event' });
  assert.equal((await patch(env, `/api/tasks/${card.id}`, STAFF, { assignee: ADMIN })).status, 400, 'a board card stays yours');
  const r = await post(env, `/api/tasks/${card.id}/share`, STAFF, { invite: [NEWBIE], ask: { to: ADMIN, due_date: '2027-02-01' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const pid = r.data.project_id;
  const p = env.DB.sqlite.prepare('SELECT * FROM projects WHERE id = ?').get(pid);
  assert.deepEqual([p.privacy, p.source, p.owner_email, p.name], ['open', 'board', STAFF, 'Spring event']);
  assert.equal(row(env, card.id).project_id, pid, 'the card moved in');
  const roles = Object.fromEntries(env.DB.sqlite.prepare('SELECT email, role FROM project_members WHERE project_id = ?').all(pid).map((m) => [m.email, m.role]));
  assert.deepEqual(roles, { [STAFF]: 'admin', [NEWBIE]: 'member', [ADMIN]: 'member' });
  assert.equal(asks(env).find((a) => a.task_id === card.id).to_email, ADMIN, 'ADMIN is asked (NEWBIE is invited)');
  // The owner can let people they invite change the settings.
  assert.equal((await call(env, `/api/projects/${pid}/members`, { method: 'PUT', as: STAFF, body: { email: NEWBIE, role: 'admin' } })).status, 200);
  // OWNER is a workspace owner; a plain member of the workspace can see it and join it without asking.
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: OUTSIDER, role: 'member' } });
  assert.ok((await call(env, '/api/workflows/joinable', { as: OUTSIDER })).data.workflows.some((w) => w.id === pid));
  assert.equal((await call(env, `/api/projects/${pid}`, { as: OUTSIDER })).status, 200, 'visible');
  assert.equal((await patch(env, `/api/tasks/${card.id}`, OUTSIDER, { title: 'x' })).status, 403, 'view only until they join');
  assert.equal((await post(env, `/api/projects/${pid}/join`, OUTSIDER)).status, 200);
  assert.equal((await patch(env, `/api/tasks/${card.id}`, OUTSIDER, { title: 'Spring event (venue)' })).status, 200);
  // Removed: out, and can't rejoin unless invited again.
  assert.equal((await call(env, `/api/projects/${pid}/members`, { method: 'PUT', as: STAFF, body: { email: OUTSIDER, role: null } })).status, 200);
  assert.equal((await call(env, `/api/projects/${pid}`, { as: OUTSIDER })).status, 404);
  assert.equal((await post(env, `/api/projects/${pid}/join`, OUTSIDER)).status, 404);
  assert.equal((await call(env, `/api/projects/${pid}/members`, { method: 'PUT', as: STAFF, body: { email: OUTSIDER, role: 'member' } })).status, 200);
  assert.equal((await call(env, `/api/projects/${pid}`, { as: OUTSIDER })).status, 200, 'invited back');
});

test('a project from Marketing Requests: the request type’s owner manages it and can make marketing people admins', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws } } });
  const pending = [];
  const res = await RequestsLink.fetch(new Request('https://tasks.overyondrdev.com/link/requests', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ link_id: 'lnk_owner1', request_ref: 'MR-2001', title: 'Booth', type_id: 'trade_show', type_name: 'Trade show kit', due_date: '2027-03-01',
      requester: GUEST, approver: NEWBIE, assignees: [STAFF], type_owner: ADMIN, steps: [] }),
  }), env, { waitUntil: (p) => pending.push(p) });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(res.status, 201, await res.clone().text());
  const pid = (await res.json()).project_id;
  const roles = Object.fromEntries(env.DB.sqlite.prepare('SELECT email, role FROM project_members WHERE project_id = ?').all(pid).map((m) => [m.email, m.role]));
  assert.equal(roles[ADMIN], 'admin', 'the type owner manages it');
  assert.equal(roles[STAFF], 'member', 'the person doing it runs it day to day');
  const deliver = env.DB.sqlite.prepare('SELECT assignee_email FROM tasks WHERE project_id = ? AND title LIKE ?').get(pid, 'Deliver:%');
  assert.equal(deliver.assignee_email, STAFF, 'an approved request is the go-ahead: assigned directly');
  // The owner can make other marketing people admins, not people outside marketing.
  assert.equal((await call(env, `/api/projects/${pid}/members`, { method: 'PUT', as: ADMIN, body: { email: NEWBIE, role: 'admin' } })).status, 200);
  const no = await call(env, `/api/projects/${pid}/members`, { method: 'PUT', as: ADMIN, body: { email: GUEST, role: 'admin' } });
  assert.equal(no.status, 400);
  assert.equal(no.data.code, 'marketing_only');
  assert.equal((await call(env, `/api/projects/${pid}/members`, { method: 'PUT', as: STAFF, body: { email: NEWBIE, role: 'viewer' } })).status, 403, 'members can’t change permissions');
});

test('reporting lines come from Marketing Requests as the person; without any line, it is a request', async () => {
  const env = await makeEnv({ lines: [] });
  const { project } = await world(env);
  const t = await task(env, OWNER, { project_id: project, title: 'Unknown lines', assignee: STAFF });
  assert.equal(t.assignee, null, 'no line known: asked, not assigned');
  assert.ok(env.REQUESTS.calls >= 1, 'asked Requests');
  const me = (await call(env, '/api/lines/me', { as: STAFF })).data;
  assert.deepEqual([me.under, me.above, me.known], [[], [], false]);
});

test('when work will really be done (pure): a queue at capacity over working days, earliest due first', async () => {
  const { schedule, fitFor, finishAfter } = await import('../public/js/workload.js');
  const { isWorkingDay } = await import('../src/holidays.js');
  const today = '2027-01-04'; // a Monday
  assert.equal(finishAfter(2, { today, perDay: 2, isWorkingDay }), '2027-01-04');
  assert.equal(finishAfter(10, { today, perDay: 2, isWorkingDay }), '2027-01-08', 'a 10-point week at 10 a week');
  assert.equal(finishAfter(12, { today, perDay: 2, isWorkingDay }), '2027-01-11', 'over the weekend');
  assert.equal(finishAfter(2, { today: '2027-01-18', perDay: 2, isWorkingDay }), '2027-01-19', 'Martin Luther King Jr. Day is skipped');
  const q = schedule([{ id: 'b', due_date: '2027-01-06', effort: 8 }, { id: 'a', due_date: '2027-01-05', effort: 3 }, { id: 'c', due_date: null, effort: 1 }], { today, capacity: 10, isWorkingDay });
  assert.deepEqual(q.map((x) => [x.id, x.finish, x.late]), [['a', '2027-01-05', false], ['b', '2027-01-11', true], ['c', '2027-01-11', false]]);
  const busy = [{ id: 'x', due_date: '2027-01-08', effort: 8 }];
  assert.deepEqual(fitFor(busy, { effort: 3, needed: '2027-01-08', today, capacity: 10, isWorkingDay }), { finish: '2027-01-11', start: '2027-01-07', fits: false }, 'work due first goes first');
  assert.deepEqual(fitFor(busy, { effort: 3, needed: '2027-01-06', today, capacity: 10, isWorkingDay }), { finish: '2027-01-05', start: today, fits: true }, 'work due later waits');
});

test('the system finds who has room before anything is sent, and flags work that will miss its date', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws } } });
  // ADMIN is full for weeks; STAFF has room.
  for (let i = 0; i < 6; i++) await task(env, OWNER, { project_id: project, title: `Big ${i}`, assignee: ADMIN, effort: 8, due_date: '2027-01-08' });
  const f = (await call(env, `/api/fit?to=${ADMIN}&effort=3&needed=2027-01-08&others=1`, { as: NEWBIE })).data;
  assert.equal(f.person.fits, false);
  assert.ok(f.others.some((o) => o.email === STAFF && o.fits), 'STAFF can make it');
  // The daily check flags ADMIN's queue to their manager (OWNER), once.
  const { workloadRisks } = await import('../src/fit.js');
  const n = await workloadRisks(env, { waitUntil() {} });
  assert.ok(n >= 1);
  assert.ok(env.DB.sqlite.prepare("SELECT 1 FROM notifications WHERE recipient = ? AND kinds LIKE '%at_risk%'").get(OWNER), 'their manager hears first');
  assert.equal(await workloadRisks(env, { waitUntil() {} }), 0, 'once per task and due date');
});

test('a person’s plate: what they’re on, in order, when each is really done, why the date matters; private work stays private', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, '/api/integrations/settings', { method: 'PUT', as: OWNER, body: { requests: { workspace_id: ws } } });
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  const first = await task(env, OWNER, { project_id: project, title: 'Launch email', assignee: ADMIN, effort: 5, due_date: '2027-01-06', priority: 'urgent' });
  const later = await task(env, OWNER, { project_id: project, title: 'Blog post', assignee: ADMIN, effort: 3, due_date: '2027-01-20' });
  await call(env, `/api/tasks/${later.id}/deps`, { method: 'POST', as: OWNER, body: { blocked_by: first.id } });
  const priv = (await call(env, '/api/projects', { method: 'POST', as: OWNER, body: { workspace_id: ws, name: 'Board stuff', privacy: 'private' } })).data.id;
  await task(env, OWNER, { project_id: priv, title: 'Secret plan', assignee: ADMIN, effort: 1, due_date: '2027-01-10' });
  const p = (await call(env, `/api/plate?email=${encodeURIComponent(ADMIN)}&effort=3&needed=2027-01-08`, { as: NEWBIE })).data;
  assert.deepEqual(p.items.map((i) => i.title), ['Launch email', 'Private work', 'Blog post'], 'in the order they’ll do it; private work hidden');
  const launch = p.items[0];
  assert.ok(launch.why.includes('Urgent'));
  assert.ok(launch.why.some((w) => /1 task waits on it/.test(w)), 'what waits on it');
  assert.ok(launch.finish && launch.due_date === '2027-01-06');
  assert.equal(p.items[1].id, null, 'no title or link for work in a project you can’t see');
  assert.equal(p.person.manager, OWNER, 'who can change it: their manager');
  assert.ok(p.landing && typeof p.landing.fits === 'boolean' && p.landing.after === 1, 'where new work would land');
  assert.equal(p.total_points, 9);
});

test('who says how big it is: the person doing it (or someone above them), never the person asking', async () => {
  const env = await makeEnv();
  const { ws, project } = await world(env);
  await call(env, `/api/workspaces/${ws}/members`, { method: 'PUT', as: OWNER, body: { email: NEWBIE, role: 'member' } });
  const t = await task(env, ADMIN, { project_id: project, title: 'Brochure', assignee: STAFF });
  const peer = await patch(env, `/api/tasks/${t.id}`, NEWBIE, { effort: 1 });
  assert.equal(peer.status, 400);
  assert.equal(peer.data.code, 'expert_sizes');
  assert.equal((await patch(env, `/api/tasks/${t.id}`, STAFF, { effort: 5 })).status, 200, 'the person doing it');
  assert.equal((await patch(env, `/api/tasks/${t.id}`, ADMIN, { effort: 3 })).status, 200, 'their manager adjusting it');
  const ask = await call(env, '/api/tasks', { method: 'POST', as: STAFF, body: { project_id: project, title: 'Ask with a size', assignee: OUTSIDER, effort: 8 } });
  assert.equal(ask.status, 400, 'asking someone for help never carries your guess of its size');
  assert.equal(ask.data.code, 'expert_sizes');
  const unassigned = await call(env, '/api/tasks', { method: 'POST', as: STAFF, body: { project_id: project, title: 'Nobody yet', effort: 3 } });
  assert.equal(unassigned.status, 400, 'unassigned work is sized by whoever takes it');
  const board = await call(env, '/api/tasks', { method: 'POST', as: STAFF, body: { title: 'My own thing', effort: 3 } });
  assert.equal(board.status, 201, 'your own board: you’re the expert');
});
