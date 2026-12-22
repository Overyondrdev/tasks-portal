// My board (src/myboard.js): everyone's own private board. Made once on the first visit (also when two first visits
// race), private to its owner (another member, a workspace admin and the app owner all get 404), never a project to
// anyone, its own rules (always theirs, no comments, the Done column = done), in My Tasks for its owner, and a card
// can move into a project but never the other way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, call, makeEnv, OWNER, STAFF, task, world } from './helpers.js';

const board = async (env, as = STAFF) => {
  const r = await call(env, '/api/board', { as });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const col = (b, name) => b.sections.find((s) => s.name === name).id;

test('my board: made on the first visit, once, even when first visits race', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => call(env, '/api/board', { as: STAFF })));
  const ids = new Set(all.map((r) => r.data.project.id));
  assert.equal(ids.size, 1, 'one board');
  const rows = env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM projects WHERE is_personal = 1 AND created_by = ?').get(STAFF);
  assert.equal(rows.n, 1, 'one personal project');
  const b = all[0].data;
  assert.equal(b.project.name, 'My board');
  assert.equal(b.project.board_by, 'section');
  assert.equal(b.project.is_personal, true);
  assert.deepEqual(b.sections.map((s) => s.name), ['To do', 'Doing', 'Done']);
  assert.equal(b.board.done_section_id, col(b, 'Done'));
  assert.equal(b.project.workspace_id, ws);
  // GET /api/me makes it too (first visit to the app), and says which it is.
  const me = (await call(env, '/api/me', { as: ADMIN })).data;
  assert.ok(me.board_id);
  assert.equal((await board(env, ADMIN)).project.id, me.board_id);
  // Someone with no workspace still has a board.
  assert.equal((await board(env, 'dee.new@overyondr.com')).sections.length, 3);
});

test('my board: only its owner can see it (another member, a workspace admin and the app owner get 404)', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  const b = await board(env, STAFF);
  const t = await task(env, STAFF, { project_id: b.project.id, title: 'Dentist bananas', due_date: '2026-12-14' });
  for (const who of [OWNER, ADMIN, 'gus.guest@overyondr.com']) {
    assert.equal((await call(env, `/api/projects/${b.project.id}`, { as: who })).status, 404, `project as ${who}`);
    assert.equal((await call(env, `/api/projects/${b.project.id}/changes`, { as: who })).status, 404);
    assert.equal((await call(env, `/api/tasks/${t.id}`, { as: who })).status, 404, `task as ${who}`);
    assert.equal((await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: who, body: { title: 'x' } })).status, 404);
    assert.equal((await call(env, `/api/tasks/${t.id}/comments`, { method: 'POST', as: who, body: { body: 'hi' } })).status, 404);
    assert.equal((await call(env, `/api/tasks/${t.id}/trash`, { method: 'POST', as: who })).status, 404);
    assert.equal((await call(env, `/api/projects/${b.project.id}/sections`, { method: 'POST', as: who, body: { name: 'Mine now' } })).status, 404);
    assert.equal((await call(env, `/api/sections/${col(b, 'Doing')}`, { method: 'PATCH', as: who, body: { name: 'x' } })).status, 404);
    assert.equal((await call(env, '/api/search?q=bananas', { as: who })).data.tasks.length, 0, `search as ${who}`);
    const cal = (await call(env, `/api/calendar?workspace=${ws}&from=2026-12-01&to=2026-12-31`, { as: who })).data;
    assert.ok(!cal.tasks.some((x) => x.id === t.id), `calendar as ${who}`);
    const wl = (await call(env, `/api/workload?workspace=${ws}&today=2026-12-11`, { as: who })).data;
    assert.ok(!wl.tasks.some((x) => x.id === t.id), `workload as ${who}`);
    assert.ok(!wl.projects.some((p) => p.id === b.project.id));
  }
  // The owner sees it in their own search, calendar and workload row (as "My board").
  assert.equal((await call(env, '/api/search?q=bananas', { as: STAFF })).data.tasks.length, 1);
  const cal = (await call(env, `/api/calendar?workspace=${ws}&from=2026-12-01&to=2026-12-31`, { as: STAFF })).data;
  assert.ok(cal.tasks.some((x) => x.id === t.id));
  assert.equal(cal.projects.find((p) => p.id === b.project.id).name, 'My board');
  const wl = (await call(env, `/api/workload?workspace=${ws}&today=2026-12-11`, { as: STAFF })).data;
  assert.ok(wl.tasks.some((x) => x.id === t.id));
  assert.deepEqual(wl.projects.find((p) => p.id === b.project.id).only, [STAFF], 'nobody else can be given it');
});

test('my board is not a project: not listed, no settings, templates, automations, fields or status updates', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  const b = await board(env, STAFF);
  const id = b.project.id;
  assert.ok(!(await call(env, `/api/workspaces/${ws}`, { as: STAFF })).data.projects.some((p) => p.id === id), 'not in the project list');
  assert.ok(!(await call(env, `/api/portfolio?workspace=${ws}`, { as: STAFF })).data.projects.some((p) => p.id === id), 'not in the Portfolio');
  assert.equal((await call(env, '/api/search?q=board', { as: STAFF })).data.projects.length, 0);
  assert.equal((await call(env, `/api/projects/${id}`, { method: 'PATCH', as: STAFF, body: { name: 'Shared now', privacy: 'workspace' } })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}`, { method: 'PATCH', as: STAFF, body: { board_by: 'status' } })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}/template`, { method: 'POST', as: STAFF, body: {} })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}/automations/done_notify`, { method: 'PUT', as: STAFF, body: { enabled: true } })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}/fields`, { method: 'POST', as: STAFF, body: { name: 'X', type: 'text' } })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}/updates`, { method: 'POST', as: STAFF, body: { status: 'on_track', note: 'x' } })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}/members`, { method: 'PUT', as: STAFF, body: { email: ADMIN, role: 'member' } })).status, 400);
  assert.equal((await call(env, `/api/projects/${id}/archive`, { method: 'POST', as: STAFF })).status, 400);
  // Its columns are its own: rename, add, reorder.
  const added = await call(env, `/api/projects/${id}/sections`, { method: 'POST', as: STAFF, body: { name: 'Waiting', after_id: col(b, 'Doing') } });
  assert.equal(added.status, 201);
  assert.equal((await call(env, `/api/sections/${col(b, 'To do')}`, { method: 'PATCH', as: STAFF, body: { name: 'Next' } })).status, 200);
  assert.deepEqual((await board(env)).sections.map((s) => s.name), ['Next', 'Doing', 'Waiting', 'Done']);
});

test('my board: always its owner’s; no comments, collaborators or dependencies; Done column = done', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const b = await board(env, STAFF);
  const t = await task(env, STAFF, { project_id: b.project.id, title: 'Book flights' });
  assert.equal(t.assignee, STAFF, 'always theirs');
  assert.equal(t.section_id, col(b, 'To do'));
  assert.equal((await call(env, '/api/tasks', { method: 'POST', as: STAFF, body: { project_id: b.project.id, title: 'x', assignee: ADMIN } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { assignee: ADMIN } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { assignee: null } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${t.id}/comments`, { method: 'POST', as: STAFF, body: { body: 'note to self' } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${t.id}/followers`, { method: 'POST', as: STAFF, body: { add: [ADMIN] } })).status, 400);
  const other = await task(env, STAFF, { project_id: project, title: 'Project work' });
  assert.equal((await call(env, `/api/tasks/${t.id}/deps`, { method: 'POST', as: STAFF, body: { blocked_by: other.id } })).status, 400);
  assert.equal((await call(env, `/api/tasks/${other.id}/deps`, { method: 'POST', as: STAFF, body: { blocked_by: t.id } })).status, 400);
  // Due date, priority, notes and checklist work as anywhere.
  const r = await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { due_date: '2026-12-20', priority: 'high', description: 'Window seat' } });
  assert.equal(r.status, 200);
  assert.equal((await call(env, `/api/tasks/${t.id}/checklist`, { method: 'POST', as: STAFF, body: { text: 'Passport' } })).status, 201);
  // Dragged into Done: done. Dragged out: open again.
  let x = (await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { section_id: col(b, 'Done') } })).data.task;
  assert.ok(x.completed_at);
  assert.equal(x.status, 'done');
  x = (await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { section_id: col(b, 'Doing') } })).data.task;
  assert.equal(x.completed_at, null);
  // Completed elsewhere (My Tasks): it goes to Done. Reopened: back to the first column.
  x = (await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { status: 'done' } })).data.task;
  assert.equal(x.section_id, col(b, 'Done'));
  x = (await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { status: 'todo' } })).data.task;
  assert.equal(x.section_id, col(b, 'To do'));
  // Added straight to Done: done.
  const d = await task(env, STAFF, { project_id: b.project.id, section_id: col(b, 'Done'), title: 'Already did it' });
  assert.ok(d.completed_at);
  // A repeating card's next one waits in To do, not in Done.
  await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { recurrence: { freq: 'weekly', interval: 1 } } });
  const done = (await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: STAFF, body: { section_id: col(b, 'Done') } })).data;
  assert.equal(done.next.section_id, col(b, 'To do'));
  // A quick add with no project lands on the board.
  const q = await task(env, STAFF, { title: 'Call the bank', assign_to_me: true });
  assert.equal(q.project_id, b.project.id);
});

test('my board in My Tasks (a setting, on by default); moving a card into a project; never the other way', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const b = await board(env, STAFF);
  const t = await task(env, STAFF, { project_id: b.project.id, title: 'Renew passport', due_date: '2026-12-11' });
  let my = (await call(env, '/api/my-tasks', { as: STAFF })).data;
  assert.ok(my.tasks.some((x) => x.id === t.id));
  assert.equal(my.projects.find((p) => p.id === b.project.id).is_personal, true);
  assert.equal(my.board_in_my_tasks, true);
  assert.equal((await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { board_in_my_tasks: false } })).status, 200);
  my = (await call(env, '/api/my-tasks', { as: STAFF })).data;
  assert.ok(!my.tasks.some((x) => x.id === t.id));
  assert.equal(my.board_in_my_tasks, false);
  // Into a project: a normal project task from then on (others can see it; still assigned to its owner).
  const m = await call(env, `/api/tasks/${t.id}/move`, { method: 'POST', as: STAFF, body: { project_id: project } });
  assert.equal(m.status, 200);
  assert.equal(m.data.task.project_id, project);
  assert.equal((await call(env, `/api/tasks/${t.id}`, { as: ADMIN })).status, 200);
  // Project tasks never come onto a board (not even your own), one at a time or in bulk.
  const p = await task(env, STAFF, { project_id: project, title: 'Team thing' });
  assert.equal((await call(env, `/api/tasks/${p.id}/move`, { method: 'POST', as: STAFF, body: { project_id: b.project.id } })).status, 400);
  const bulk = await call(env, '/api/tasks/bulk', { method: 'POST', as: STAFF, body: { ids: [p.id], set: { project_id: b.project.id } } });
  assert.equal((await call(env, `/api/tasks/${p.id}`, { as: STAFF })).data.task.project_id, project, `bulk refused: ${JSON.stringify(bulk.data)}`);
  // Another person's board is not a destination either (404: it doesn't exist for them).
  const theirs = await board(env, ADMIN);
  assert.equal((await call(env, `/api/tasks/${p.id}/move`, { method: 'POST', as: STAFF, body: { project_id: theirs.project.id } })).status, 404);
});

test('my board: an earlier personal list becomes the board, with its tasks', async () => {
  const env = await makeEnv();
  const { ws } = await world(env);
  const db = env.DB.sqlite;
  const ts = '2026-12-01T10:00:00.000Z';
  db.prepare("INSERT INTO projects (id, workspace_id, name, privacy, default_view, owner_email, is_personal, created_by, created_at, updated_at) VALUES ('oldlist', ?, 'My own tasks', 'private', 'list', ?, 1, ?, ?, ?)").run(ws, STAFF, STAFF, ts, ts);
  db.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES ('oldlist', ?, 'admin', ?, ?)").run(STAFF, STAFF, ts);
  db.prepare("INSERT INTO sections (id, project_id, name, rank, created_at) VALUES ('oldsec', 'oldlist', 'Tasks', 'V', ?)").run(ts);
  db.prepare("INSERT INTO tasks (id, project_id, section_id, title, assignee_email, priority, status, rank, created_by, created_at, updated_at) VALUES ('t-open', 'oldlist', 'oldsec', 'Open one', NULL, 'none', 'todo', 'V', ?, ?, ?)").run(STAFF, ts, ts);
  db.prepare("INSERT INTO tasks (id, project_id, section_id, title, assignee_email, priority, status, rank, completed_at, created_by, created_at, updated_at) VALUES ('t-done', 'oldlist', 'oldsec', 'Done one', ?, 'none', 'done', 'W', ?, ?, ?, ?)").run(STAFF, ts, STAFF, ts, ts);
  const b = await board(env, STAFF);
  assert.equal(b.project.id, 'oldlist');
  assert.equal(b.project.name, 'My board');
  assert.deepEqual(b.sections.map((s) => s.name), ['To do', 'Doing', 'Done']);
  assert.equal(b.tasks.find((t) => t.id === 't-done').section_id, col(b, 'Done'));
  assert.equal(b.tasks.find((t) => t.id === 't-open').section_id, col(b, 'To do'));
  assert.equal(b.tasks.find((t) => t.id === 't-open').assignee, STAFF);
});

test('my board on staging: the fictional people’s boards start with a few of their own to-dos; production stays empty', async () => {
  const env = await makeEnv({ STAGING: '1' });
  const olive = 'olive.owner@overyondr.com';
  const b = await board(env, olive);
  assert.ok(b.tasks.filter((t) => !t.parent_id).length >= 3, 'demo to-dos');
  assert.ok(b.tasks.some((t) => t.completed_at && t.section_id === b.board.done_section_id), 'one already done');
  assert.ok(b.tasks.every((t) => t.assignee === olive));
  const again = await board(env, olive);
  assert.equal(again.tasks.length, b.tasks.length, 'seeded once');
  const prod = await makeEnv();
  assert.equal((await board(prod, olive)).tasks.length, 0);
});

// ---------------------------------------------------------------- My work (owner, 21 Dec 2026)
test('my work: the board also holds the project tasks assigned to me, each with its project', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const mine = await task(env, OWNER, { project_id: project, title: 'Write the launch copy', assignee: STAFF, due_date: '2026-12-22' });
  await task(env, OWNER, { project_id: project, title: 'Someone else’s job', assignee: ADMIN });
  const sub = await task(env, OWNER, { parent_id: mine.id, title: 'A subtask', assignee: STAFF });
  const b = await board(env, STAFF);
  const card = b.tasks.find((t) => t.id === mine.id);
  assert.ok(card, 'my project task is on my board');
  assert.equal(card.from_project.id, project);
  assert.equal(card.from_project.name, 'Launch');
  assert.equal(card.section_id, col(b, 'To do'), 'starts in the first column');
  assert.ok(!b.tasks.some((t) => t.title === 'Someone else’s job'), 'not other people’s tasks');
  assert.ok(!b.tasks.some((t) => t.id === sub.id), 'not subtasks');
  // Other people never see my board, so never my project tasks through it
  assert.ok(!(await board(env, ADMIN)).tasks.some((t) => t.id === mine.id));
});

test('my work: placing a project task on my board is my view only; Done completes it, out of Done reopens it', async () => {
  const env = await makeEnv();
  const { project } = await world(env);
  const t = await task(env, OWNER, { project_id: project, title: 'Brief the designer', assignee: STAFF });
  const b = await board(env, STAFF);
  const place = (section_id, as = STAFF, rank = 'k', id = t.id) => call(env, '/api/board/place', { method: 'PUT', as, body: { task_id: id, section_id, rank } });
  let r = await place(col(b, 'Doing'));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.task.section_id, col(b, 'Doing'));
  const inProject = (await call(env, `/api/tasks/${t.id}`, { as: OWNER })).data.task;
  assert.notEqual(inProject.section_id, col(b, 'Doing'), 'the task stays in its project section');
  assert.equal(inProject.completed_at, null);
  assert.equal((await board(env, STAFF)).tasks.find((x) => x.id === t.id).section_id, col(b, 'Doing'), 'the place is kept');
  r = await place(col(b, 'Done'));
  assert.equal(r.status, 200);
  assert.ok((await call(env, `/api/tasks/${t.id}`, { as: OWNER })).data.task.completed_at, 'Done completes it in its project too');
  r = await place(col(b, 'To do'));
  assert.equal((await call(env, `/api/tasks/${t.id}`, { as: OWNER })).data.task.completed_at, null, 'out of Done reopens it');
  // Completed elsewhere: it shows in Done
  await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: OWNER, body: { status: 'done' } });
  assert.equal((await board(env, STAFF)).tasks.find((x) => x.id === t.id).section_id, col(b, 'Done'));
  // Refused: someone else's task, a column that isn't on my board, a bad position
  const other = await task(env, OWNER, { project_id: project, title: 'Not mine', assignee: ADMIN });
  assert.equal((await place(col(b, 'Doing'), STAFF, 'k', other.id)).status, 400);
  const ab = await board(env, ADMIN);
  assert.equal((await place(col(ab, 'Doing'))).status, 400, 'another person’s column');
  assert.equal((await place(col(b, 'Doing'), STAFF, '!!')).status, 400);
  assert.equal((await place(col(b, 'Doing'), 'gus.guest@overyondr.com')).status, 404, 'a person who can’t see the task');
});
