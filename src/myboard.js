// My board: each person's own private Kanban (docs/SPEC.md "My board"), separate from every project they create or
// belong to. It is stored as a personal project (projects.is_personal = 1; src/access.js gives it to its owner alone:
// never to workspace admins, app admins or app owners, so everyone else gets 404) and recorded in personal_boards.
// It is never a project to anyone: it is left out of project lists, the Portfolio, templates, automations, custom
// fields, status updates and the Marketing Requests link, and tasks on it are always its owner's (no assignee, no
// comments, no collaborators, no dependencies). A board task can be moved into a project; a project task never comes in.
//
// Made on the first visit (GET /api/me, GET /api/board, or a quick add with no project), once: the row is claimed with
// INSERT OR IGNORE on the person's email inside the same transaction that writes the project, so two first visits at
// once make one board (the loser's guarded inserts do nothing). A personal list from before (My Tasks quick add)
// becomes the board, with its tasks: completed ones go to Done.
import { bad } from './http.js';
import { byRank, isRank, rankAfter } from '../public/js/rank.js';
import { newId, nowIso, quietly } from './util.js';
import { hydrate, projectData, updateTask } from './tasks.js';
import { taskAccess, visibleProjects } from './access.js';
import { seedBoardDemo } from './board-demo.js';

export const BOARD_NAME = 'My board';
export const DEFAULT_COLUMNS = ['To do', 'Doing', 'Done'];
/** A person with no workspace still gets a board; it sits in no workspace. */
export const NO_WORKSPACE = 'personal';

/** The person's board, if it exists: { project_id, done_section_id } (done_section_id null once that column is archived). */
export async function boardRow(env, email) {
  const row = await env.DB.prepare(`SELECT b.project_id, s.id AS done_section_id FROM personal_boards b
    LEFT JOIN sections s ON s.id = b.done_section_id AND s.archived_at IS NULL WHERE b.email = ?`).bind(email).first();
  return row || null;
}

/** The board a personal project is (its live Done column), or null for every other project. */
export async function boardOfProject(env, project) {
  if (!project || !project.is_personal) return null;
  const row = await env.DB.prepare(`SELECT b.email, s.id AS done_section_id FROM personal_boards b
    LEFT JOIN sections s ON s.id = b.done_section_id AND s.archived_at IS NULL WHERE b.project_id = ?`).bind(project.id).first();
  return row || null;
}

/** The first column that is not the Done column (where a task goes back to when it is reopened). */
export async function firstOpenColumn(env, projectId, doneId) {
  const { results } = await env.DB.prepare('SELECT id, rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
  const open = results.sort(byRank).filter((s) => s.id !== doneId);
  return open.length ? open[0].id : null;
}

/** The person's board, made on first use. Returns { project_id, done_section_id, created }. */
export async function ensureBoard(env, user) {
  const have = await boardRow(env, user.email);
  if (have) return { ...have, created: false };
  const email = user.email;
  const ts = nowIso();
  const doneId = newId(); // the Done column's id doubles as this attempt's claim
  const CLAIMED = 'EXISTS (SELECT 1 FROM personal_boards WHERE email = ? AND done_section_id = ?)';
  const claimArgs = [email, doneId];
  const old = await env.DB.prepare(`SELECT p.id FROM projects p JOIN project_members pm ON pm.project_id = p.id AND pm.email = ? AND pm.role = 'admin'
    WHERE p.is_personal = 1 AND p.created_by = ? AND p.trashed_at IS NULL ORDER BY p.created_at LIMIT 1`).bind(email, email).first();
  const projectId = old ? old.id : newId();
  const stmts = [env.DB.prepare('INSERT OR IGNORE INTO personal_boards (email, project_id, done_section_id, created_at) VALUES (?, ?, ?, ?)').bind(email, projectId, doneId, ts)];
  const section = (id, name, rank) => env.DB.prepare(`INSERT INTO sections (id, project_id, name, rank, created_at) SELECT ?, ?, ?, ?, ? WHERE ${CLAIMED}`)
    .bind(id, projectId, name, rank, ts, ...claimArgs);
  if (old) {
    // The earlier personal list becomes the board: its default "Tasks" section is To do; Doing and Done follow.
    const { results } = await env.DB.prepare('SELECT id, name, rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
    const secs = results.sort(byRank);
    let rank = secs.length ? secs[secs.length - 1].rank : null;
    stmts.push(env.DB.prepare(`UPDATE projects SET name = ?, board_by = 'section', default_view = 'board', privacy = 'private', updated_at = ? WHERE id = ? AND ${CLAIMED}`)
      .bind(BOARD_NAME, ts, projectId, ...claimArgs));
    if (secs.length === 1 && secs[0].name === 'Tasks') stmts.push(env.DB.prepare(`UPDATE sections SET name = ? WHERE id = ? AND ${CLAIMED}`).bind(DEFAULT_COLUMNS[0], secs[0].id, ...claimArgs));
    else if (!secs.length) { rank = rankAfter(rank); stmts.push(section(newId(), DEFAULT_COLUMNS[0], rank)); }
    rank = rankAfter(rank); stmts.push(section(newId(), DEFAULT_COLUMNS[1], rank));
    rank = rankAfter(rank); stmts.push(section(doneId, DEFAULT_COLUMNS[2], rank));
    // Completed tasks (and their subtasks) go to Done; every task on it is its owner's.
    stmts.push(env.DB.prepare(`UPDATE tasks SET section_id = ? WHERE project_id = ? AND parent_id IS NULL AND completed_at IS NOT NULL AND ${CLAIMED}`).bind(doneId, projectId, ...claimArgs));
    stmts.push(env.DB.prepare(`UPDATE tasks SET section_id = ? WHERE parent_id IN (SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULL AND section_id = ?) AND ${CLAIMED}`)
      .bind(doneId, projectId, doneId, ...claimArgs));
    stmts.push(env.DB.prepare(`UPDATE tasks SET assignee_email = ? WHERE project_id = ? AND (assignee_email IS NULL OR assignee_email != ?) AND ${CLAIMED}`).bind(email, projectId, email, ...claimArgs));
  } else {
    const ws = await env.DB.prepare('SELECT workspace_id FROM workspace_members WHERE email = ? ORDER BY added_at LIMIT 1').bind(email).first();
    stmts.push(env.DB.prepare(`INSERT INTO projects (id, workspace_id, name, privacy, default_view, board_by, owner_email, is_personal, created_by, created_at, updated_at)
      SELECT ?, ?, ?, 'private', 'board', 'section', ?, 1, ?, ?, ? WHERE ${CLAIMED}`).bind(projectId, ws ? ws.workspace_id : NO_WORKSPACE, BOARD_NAME, email, email, ts, ts, ...claimArgs));
    stmts.push(env.DB.prepare(`INSERT INTO project_members (project_id, email, role, added_by, added_at) SELECT ?, ?, 'admin', ?, ? WHERE ${CLAIMED}`).bind(projectId, email, email, ts, ...claimArgs));
    let rank = null;
    DEFAULT_COLUMNS.forEach((name, i) => { rank = rankAfter(rank); stmts.push(section(i === 2 ? doneId : newId(), name, rank)); });
  }
  await env.DB.batch(stmts);
  const row = await boardRow(env, email);
  if (!row) throw bad('Your board could not be made. Try again.');
  const created = row.done_section_id === doneId;
  // Staging only: the fictional people's boards start with a few of their own to-dos (src/board-demo.js).
  if (created) await quietly('board demo', () => seedBoardDemo(env, user, row));
  return { ...row, created };
}

// ---------------------------------------------------------------- My work (owner, 21 Dec 2026)
// "My board needs to house my personal tasks and the tasks that I am responsible for in other projects. I can jump to
// other projects from my board." The board also shows every open project task assigned to its owner (and the ones
// completed in the last 7 days), each with its project. Where such a card sits is the owner's own view, kept in
// board_places; the task stays in its project's section. Moving one into the Done column completes it (in its project
// too), out of it reopens it; a project task completed elsewhere shows in Done.

const RECENT_DAYS = 7;

/** The project tasks assigned to `user` that their board shows, shaped like board cards (section_id, rank = the place). */
async function assignedCards(env, user, b, sections, own = []) {
  const since = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString();
  const [projects, { results }, places] = await Promise.all([
    visibleProjects(env, user),
    env.DB.prepare(`SELECT * FROM tasks WHERE assignee_email = ? AND project_id != ? AND parent_id IS NULL AND trashed_at IS NULL
      AND (completed_at IS NULL OR completed_at > ?) ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date, rank LIMIT 500`).bind(user.email, b.project_id, since).all(),
    env.DB.prepare('SELECT task_id, section_id, rank FROM board_places WHERE email = ?').bind(user.email).all(),
  ]);
  const proj = new Map(projects.filter((p) => !p.is_personal && !p.archived_at && !p.trashed_at).map((p) => [p.id, p]));
  const rows = results.filter((t) => proj.has(t.project_id));
  if (!rows.length) return [];
  const cards = await hydrate(env, rows);
  const live = new Set(sections.map((x) => x.id));
  const done = b.done_section_id && live.has(b.done_section_id) ? b.done_section_id : null;
  const first = sections.find((x) => x.id !== done);
  const place = new Map(places.results.map((r) => [r.task_id, r]));
  // Cards without a place go at the bottom of their column, soonest due first (the query's order).
  const lastRank = new Map();
  for (const t of own) if (!t.parent_id && (!lastRank.has(t.section_id) || t.rank > lastRank.get(t.section_id))) lastRank.set(t.section_id, t.rank);
  return cards.map((t) => {
    const p = place.get(t.id);
    let section = p && live.has(p.section_id) ? p.section_id : first ? first.id : null;
    if (t.completed_at && done) section = done;
    else if (!t.completed_at && section === done) section = first ? first.id : section;
    let rank = p && p.section_id === section ? p.rank : null;
    if (!rank) rank = rankAfter(lastRank.get(section) || null);
    if (!lastRank.has(section) || rank > lastRank.get(section)) lastRank.set(section, rank);
    const pr = proj.get(t.project_id);
    return { ...t, section_id: section, rank, from_project: { id: pr.id, name: pr.name, color: pr.color || null, default_view: pr.default_view || 'board' } };
  });
}

/** GET /api/board: the person's board (made on the first visit), as a project's views read it, plus its Done column,
 * plus the project tasks assigned to them (`from_project` on each). */
export async function boardData(env, user) {
  const b = await ensureBoard(env, user);
  const data = await projectData(env, user, b.project_id);
  const assigned = await quietly('my work', () => assignedCards(env, user, b, data.sections, data.tasks), []);
  return { ...data, tasks: [...data.tasks, ...assigned], board: { done_section_id: b.done_section_id || null, created: b.created } };
}

/**
 * PUT /api/board/place { task_id, section_id, rank }: put a project task assigned to me in a column of my board. Into
 * Done completes it, out of Done reopens it (both through updateTask, so its project's rules and alerts apply).
 */
export async function placeOnBoard(env, ctx, user, body) {
  const b = await ensureBoard(env, user);
  const taskId = String(body.task_id || '').slice(0, 40);
  const sectionId = String(body.section_id || '').slice(0, 40);
  const rank = String(body.rank || '').slice(0, 64);
  if (!isRank(rank)) throw bad('Give the card a position.');
  const { task } = await taskAccess(env, user, taskId, 'view');
  if (task.project_id === b.project_id) throw bad('Cards of your own move with the board itself.');
  if (task.assignee_email !== user.email || task.parent_id) throw bad('Only tasks assigned to you go on your board.');
  const sec = await env.DB.prepare('SELECT id FROM sections WHERE id = ? AND project_id = ? AND archived_at IS NULL').bind(sectionId, b.project_id).first();
  if (!sec) throw bad('That column is not on your board.');
  const done = b.done_section_id || null;
  if (done && sectionId === done && !task.completed_at) await updateTask(env, ctx, user, task.id, { status: 'done' });
  else if (done && sectionId !== done && task.completed_at) await updateTask(env, ctx, user, task.id, { status: 'todo' });
  await env.DB.prepare(`INSERT INTO board_places (email, task_id, section_id, rank, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (email, task_id) DO UPDATE SET section_id = excluded.section_id, rank = excluded.rank, updated_at = excluded.updated_at`)
    .bind(user.email, task.id, sectionId, rank, nowIso()).run();
  const data = await boardData(env, user);
  return { task: data.tasks.find((t) => t.id === task.id) || null };
}
