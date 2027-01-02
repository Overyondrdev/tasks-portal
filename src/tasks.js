// Tasks: create, read, change, move, complete, trash and restore; subtasks, checklists, collaborators (followers),
// tags, dependencies ("blocked by") and recurring tasks. Roles come from ./access.js (edit needed for changes).
// Every change records the task's history (activity) and tells the people it concerns (./inbox.js).
import { appRoleOf, atLeastLevel, projectAccess, taskAccess, visibleProjects } from './access.js';
import { bad, forbidden, notFound } from './http.js';
import { notifyTask } from './inbox.js';
import { resolveAsks } from './emailrule.js';
import { addDays, isIsoDate, todayIn } from '../public/js/dates.js';
import { byRank, isRank, rankAfter, rankBefore, rankBetween } from '../public/js/rank.js';
import { cleanRule, nextDue } from '../public/js/recur.js';
import { cleanEmails, newId, nowIso, parseJson, quietly, str } from './util.js';
import { rememberPeople } from './people.js';
import { fieldStatements, fieldValues, projectFields } from './fields.js';
import { linkCounts, linksFor } from './links.js';
import { afterChecklist, afterCreate, afterUpdate, ruleOn } from './automations.js';
import { CHANNELS, cleanEffort } from '../public/js/fields.js';
import { boardOfProject, ensureBoard, firstOpenColumn } from './myboard.js';
import { getPrefs } from './prefs.js';
import { asksOn, authorityOf, createAsk, decide, maySize, openAsk, SIZE_RULE } from './asks.js';
import { canDirect, lines } from './lines.js';
import { fillEstimate } from './learn.js';
import { capacityFor } from './fit.js';

const MINE_ONLY = 'Tasks on your board are always yours. Move it into a project to give it to someone.';

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
export const STATUSES = ['todo', 'doing', 'review', 'done'];
const MAX_TITLE = 300;
const MAX_DESC = 20000;

// ---------------------------------------------------------------- reading

const COUNTS = (where) => [
  `SELECT t.id AS id, (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id AND s.trashed_at IS NULL) AS subtasks,
     (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id AND s.trashed_at IS NULL AND s.completed_at IS NOT NULL) AS subtasks_done,
     (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id AND c.trashed_at IS NULL) AS comments,
     (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id AND a.trashed_at IS NULL) AS attachments,
     (SELECT COUNT(*) FROM checklist_items k WHERE k.task_id = t.id AND k.archived_at IS NULL) AS checklist,
     (SELECT COUNT(*) FROM checklist_items k WHERE k.task_id = t.id AND k.archived_at IS NULL AND k.done = 1) AS checklist_done,
     (SELECT COUNT(*) FROM task_deps d JOIN tasks b ON b.id = d.blocked_by WHERE d.task_id = t.id AND b.completed_at IS NULL AND b.trashed_at IS NULL) AS blocked_by_open
   FROM tasks t WHERE ${where}`,
];

/** A task row as the API returns it. `extra` = { tags, counts, fields, links }. */
export function shape(t, extra = {}) {
  const c = extra.counts || {};
  return {
    id: t.id, project_id: t.project_id, section_id: t.section_id, parent_id: t.parent_id, title: t.title,
    description: t.description, assignee: t.assignee_email, start_date: t.start_date, due_date: t.due_date,
    priority: t.priority, status: t.status, rank: t.rank, recurrence: parseJson(t.recurrence, null),
    completed_at: t.completed_at, completed_by: t.completed_by, created_by: t.created_by, created_at: t.created_at,
    updated_at: t.updated_at, updated_by: t.updated_by, trashed_at: t.trashed_at,
    tags: extra.tags || [],
    subtasks: c.subtasks || 0, subtasks_done: c.subtasks_done || 0, comments: c.comments || 0, attachments: c.attachments || 0,
    checklist: c.checklist || 0, checklist_done: c.checklist_done || 0, blocked: (c.blocked_by_open || 0) > 0,
    effort: t.effort == null ? null : t.effort, effort_source: t.effort_source || null, effort_basis: t.effort_basis || null, publish_date: t.publish_date || null, channel: t.channel || null,
    fields: extra.fields || {}, links: extra.links || 0,
  };
}

/** Tags and counts for a set of tasks, read in a few queries (chunks of 80 ids). */
async function hydrate(env, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const tags = new Map();
  const counts = new Map();
  const [fields, links] = await Promise.all([fieldValues(env, ids), linkCounts(env, ids)]);
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const q = chunk.map(() => '?').join(',');
    const [tg, ct] = await env.DB.batch([
      env.DB.prepare(`SELECT task_id, tag FROM task_tags WHERE task_id IN (${q}) ORDER BY tag`).bind(...chunk),
      env.DB.prepare(COUNTS(`t.id IN (${q})`)[0]).bind(...chunk),
    ]);
    for (const r of tg.results) { if (!tags.has(r.task_id)) tags.set(r.task_id, []); tags.get(r.task_id).push(r.tag); }
    for (const r of ct.results) counts.set(r.id, r);
  }
  return rows.map((r) => shape(r, { tags: tags.get(r.id) || [], counts: counts.get(r.id), fields: fields.get(r.id), links: links.get(r.id) }));
}
export { hydrate };

/** Everything a project's views need, in one batch: sections, tasks (with subtasks), members, tags. */
export async function projectData(env, user, projectId) {
  const { project, level } = await projectAccess(env, user, projectId);
  const [sec, tasks, tags, counts, members, wsm, deps, fv, lc] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId),
    env.DB.prepare('SELECT * FROM tasks WHERE project_id = ? AND trashed_at IS NULL').bind(projectId),
    env.DB.prepare('SELECT tt.task_id, tt.tag FROM task_tags tt JOIN tasks t ON t.id = tt.task_id WHERE t.project_id = ? AND t.trashed_at IS NULL ORDER BY tt.tag').bind(projectId),
    env.DB.prepare(COUNTS('t.project_id = ? AND t.trashed_at IS NULL')[0]).bind(projectId),
    env.DB.prepare('SELECT pm.email, pm.role, p.name FROM project_members pm LEFT JOIN people p ON p.email = pm.email WHERE pm.project_id = ? ORDER BY pm.email').bind(projectId),
    env.DB.prepare(`SELECT wm.email, wm.role, p.name FROM workspace_members wm LEFT JOIN people p ON p.email = wm.email
      WHERE wm.workspace_id = ? ${project.privacy === 'private' ? "AND wm.role IN ('owner', 'admin')" : "AND wm.role != 'guest'"} ORDER BY wm.email`).bind(project.workspace_id),
    env.DB.prepare(`SELECT d.task_id, d.blocked_by FROM task_deps d JOIN tasks t ON t.id = d.task_id JOIN tasks b ON b.id = d.blocked_by
      WHERE t.project_id = ? AND b.project_id = ? AND t.trashed_at IS NULL AND b.trashed_at IS NULL`).bind(projectId, projectId),
    env.DB.prepare('SELECT v.task_id, v.field_id, v.value FROM task_field_values v JOIN tasks t ON t.id = v.task_id WHERE t.project_id = ? AND t.trashed_at IS NULL AND v.value IS NOT NULL').bind(projectId),
    env.DB.prepare('SELECT l.task_id, COUNT(*) AS n FROM task_links l JOIN tasks t ON t.id = l.task_id WHERE t.project_id = ? AND l.removed_at IS NULL GROUP BY l.task_id').bind(projectId),
  ]);
  const tagMap = new Map();
  for (const r of tags.results) { if (!tagMap.has(r.task_id)) tagMap.set(r.task_id, []); tagMap.get(r.task_id).push(r.tag); }
  const countMap = new Map(counts.results.map((r) => [r.id, r]));
  const fieldMap = new Map();
  for (const r of fv.results) { if (!fieldMap.has(r.task_id)) fieldMap.set(r.task_id, {}); fieldMap.get(r.task_id)[r.field_id] = parseJson(r.value, null); }
  const linkMap = new Map(lc.results.map((r) => [r.task_id, r.n]));
  const all = tasks.results.map((t) => shape(t, { tags: tagMap.get(t.id) || [], counts: countMap.get(t.id), fields: fieldMap.get(t.id), links: linkMap.get(t.id) }));
  // People who can see this project: its members, plus the workspace members who see it through the workspace.
  const people = new Map();
  for (const m of wsm.results) people.set(m.email, { email: m.email, name: m.name || null, role: null, via: 'workspace', ws_role: m.role });
  for (const m of members.results) people.set(m.email, { ...(people.get(m.email) || { via: 'project' }), email: m.email, name: m.name || null, role: m.role });
  return {
    project: shapeProject(project, level),
    sections: sec.results.sort(byRank),
    tasks: all,
    people: [...people.values()],
    fields: await projectFields(env, projectId),
    deps: deps.results,
    server_time: nowIso(),
  };
}

export function shapeProject(p, level) {
  return {
    id: p.id, workspace_id: p.workspace_id, name: p.name, description: p.description, color: p.color, privacy: p.privacy,
    default_view: p.default_view, board_by: p.board_by || 'status', owner: p.owner_email, start_date: p.start_date, due_date: p.due_date,
    is_template: !!p.is_template, is_personal: !!p.is_personal, source: p.source, source_ref: p.source_ref,
    created_by: p.created_by, created_at: p.created_at, updated_at: p.updated_at, archived_at: p.archived_at, trashed_at: p.trashed_at, level,
    vertical: p.vertical || null, region: p.region || null, status_day: p.status_day == null ? null : p.status_day,
  };
}

/** Tasks changed in a project since `since` (presence-lite polling: "updated by Bea just now"). */
export async function projectChanges(env, user, projectId, since) {
  await projectAccess(env, user, projectId);
  const s = typeof since === 'string' && since.length >= 20 ? since : new Date(Date.now() - 60000).toISOString();
  const { results } = await env.DB.prepare('SELECT * FROM tasks WHERE project_id = ? AND updated_at > ? ORDER BY updated_at LIMIT 200').bind(projectId, s).all();
  return { tasks: await hydrate(env, results), server_time: nowIso() };
}

/** One task with everything the detail panel shows. */
export async function taskDetail(env, user, id) {
  const { task, project, level } = await taskAccess(env, user, id).catch((e) => followerAccess(env, user, id, e));
  const [subs, check, comments, reacts, atts, followers, blockers, blocking, act, crumbs] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM tasks WHERE parent_id = ? AND trashed_at IS NULL').bind(id),
    env.DB.prepare('SELECT id, text, done, rank, done_by, done_at FROM checklist_items WHERE task_id = ? AND archived_at IS NULL').bind(id),
    env.DB.prepare('SELECT id, author_email, body, created_at, edited_at FROM comments WHERE task_id = ? AND trashed_at IS NULL ORDER BY created_at, id').bind(id),
    env.DB.prepare('SELECT r.comment_id, r.email, r.emoji FROM reactions r JOIN comments c ON c.id = r.comment_id WHERE c.task_id = ?').bind(id),
    env.DB.prepare('SELECT id, name, content_type, size, uploaded_by, created_at FROM attachments WHERE task_id = ? AND trashed_at IS NULL ORDER BY created_at').bind(id),
    env.DB.prepare('SELECT f.email, f.role, p.name FROM task_followers f LEFT JOIN people p ON p.email = f.email WHERE f.task_id = ? ORDER BY f.added_at').bind(id),
    env.DB.prepare('SELECT t.id, t.title, t.completed_at, t.project_id, t.assignee_email FROM task_deps d JOIN tasks t ON t.id = d.blocked_by WHERE d.task_id = ? AND t.trashed_at IS NULL').bind(id),
    env.DB.prepare('SELECT t.id, t.title, t.completed_at, t.project_id, t.assignee_email FROM task_deps d JOIN tasks t ON t.id = d.task_id WHERE d.blocked_by = ? AND t.trashed_at IS NULL').bind(id),
    env.DB.prepare('SELECT id, actor, action, detail, created_at FROM activity WHERE task_id = ? ORDER BY id DESC LIMIT 100').bind(id),
    env.DB.prepare('SELECT id, title FROM tasks WHERE id = ?').bind(task.parent_id || ''),
  ]);
  const [shaped] = await hydrate(env, [task]);
  const byComment = new Map();
  for (const r of reacts.results) {
    if (!byComment.has(r.comment_id)) byComment.set(r.comment_id, {});
    const m = byComment.get(r.comment_id);
    (m[r.emoji] = m[r.emoji] || []).push(r.email);
  }
  // Dependencies may sit in projects this person can't open: show those as "a task in another project".
  const visible = new Set((await visibleProjects(env, user)).map((p) => p.id));
  const dep = (t) => (visible.has(t.project_id) ? { id: t.id, title: t.title, done: !!t.completed_at, project_id: t.project_id, assignee: t.assignee_email } : { id: null, title: 'A task you can’t open', done: !!t.completed_at });
  return {
    task: shaped,
    project: shapeProject(project, level),
    parent: crumbs.results[0] || null,
    subtasks: (await hydrate(env, subs.results)).sort(byRank),
    checklist: check.results.sort(byRank).map((c) => ({ ...c, done: !!c.done })),
    comments: comments.results.map((c) => ({ ...c, reactions: byComment.get(c.id) || {} })),
    attachments: atts.results,
    followers: followers.results,
    blocked_by: blockers.results.map(dep),
    blocking: blocking.results.map(dep),
    activity: act.results.map((a) => ({ ...a, detail: parseJson(a.detail, {}) })),
    following: followers.results.some((f) => f.email === user.email),
    people: await taskPeople(env, task, followers.results),
    watching_only: level === 'follow',
    links: await linksFor(env, id),
    asks: await asksOn(env, id),
    fields: await projectFields(env, task.project_id),
    server_time: nowIso(),
  };
}

/**
 * Someone following a task they can't otherwise open (owner, 2 Jan 2027: people "can tag other people in the org so that
 * others can watch and follow along with the progress but don't interfere with the actual work"): they see this task,
 * read only (level 'follow': no edits, no comments). Anyone else: the original "not found".
 */
async function followerAccess(env, user, id, err) {
  const row = await env.DB.prepare('SELECT 1 FROM task_followers WHERE task_id = ? AND email = ?').bind(id, user.email).first();
  if (!row) throw err;
  const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  const project = task && (await env.DB.prepare('SELECT * FROM projects WHERE id = ? AND trashed_at IS NULL').bind(task.project_id).first());
  if (!task || !project) throw err;
  return { task, project, level: 'follow' };
}

/**
 * A task's people by role (owner, 2 Jan 2027): the requester (who asked for it: the Marketing Requests requester, else
 * the person who asked for it in Tasks, else whoever made it for someone else), the approvers (Marketing Requests), the
 * contributors (the assignee and the people helping do it) and the followers (watching only).
 */
async function taskPeople(env, task, rows) {
  const name = (e) => rows.find((r) => r.email === e)?.name || null;
  const link = await env.DB.prepare(`SELECT requester, approver FROM request_links WHERE project_id = ? OR deliver_task_id = ?
    OR link_id = (SELECT link_id FROM request_step_tasks WHERE task_id = ?) LIMIT 1`).bind(task.project_id, task.id, task.id).first().catch(() => null);
  const ask = await env.DB.prepare("SELECT from_email FROM task_asks WHERE task_id = ? AND kind = 'task' AND status IN ('accepted', 'pending') ORDER BY created_at DESC LIMIT 1")
    .bind(task.id).first().catch(() => null);
  const requester = (link && link.requester) || (ask && ask.from_email) || (task.created_by && task.created_by !== task.assignee_email ? task.created_by : null);
  const approvers = [link && link.approver].filter(Boolean);
  const contributors = [...new Set([task.assignee_email, ...rows.filter((r) => r.role === 'contributor').map((r) => r.email)].filter(Boolean))];
  const taken = new Set([...contributors, requester, ...approvers].filter(Boolean));
  const followers = rows.filter((r) => r.role !== 'contributor' && !taken.has(r.email)).map((r) => r.email);
  const who = (e, extra = {}) => ({ email: e, name: name(e), ...extra });
  return {
    requester: requester ? who(requester) : null,
    approvers: approvers.map((e) => who(e)),
    contributors: contributors.map((e) => who(e, { assignee: e === task.assignee_email })),
    followers: followers.map((e) => who(e)),
  };
}

// ---------------------------------------------------------------- validation

function dateOrNull(v, label) {
  if (v === null || v === '' || v === undefined) return null;
  if (!isIsoDate(v)) throw bad(`${label} must be a date (YYYY-MM-DD).`);
  return v;
}
function cleanTags(list) {
  if (!Array.isArray(list)) throw bad('Tags must be a list.');
  return [...new Set(list.map((t) => str(t, 40).toLowerCase().replace(/^#/, '').replace(/\s+/g, '-')).filter((t) => /^[\p{L}\p{N}_-]{1,40}$/u.test(t)))].slice(0, 20);
}
function cleanChannel(v) {
  if (v === null || v === '' || v === undefined) return null;
  if (!CHANNELS.includes(v)) throw bad('Pick a channel.');
  return v;
}
function effortOrThrow(v) {
  const e = cleanEffort(v);
  if (e === undefined) throw bad('Effort is a size (S, M, L, XL) or a number of points from 0 to 99.');
  return e;
}
async function assigneeOk(env, project, email) {
  // The assignee must be able to see the project (otherwise the task would vanish for them).
  const user = { email, app: await appRoleOf(env, email) };
  try { await projectAccess(env, user, project.id); return true; } catch { return false; }
}

// ---------------------------------------------------------------- activity

/** A manager giving work to someone in their line who isn't on the project yet: they join it as a member. */
async function addAsMember(env, project, email, by) {
  if (project.is_personal) return;
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'member', ?, ?) ON CONFLICT(project_id, email) DO NOTHING").bind(project.id, email, by, ts),
    env.DB.prepare("INSERT OR IGNORE INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, 'guest', ?, ?)").bind(project.workspace_id, email, by, ts),
  ]);
}

export async function logActivity(env, actor, task, action, detail = {}) {
  await quietly('activity', () => env.DB.prepare('INSERT INTO activity (task_id, project_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(task.id, task.project_id, actor, action, JSON.stringify(detail), nowIso()).run());
}
/** Someone joins a task's people: as a follower (watching) or a contributor (doing the work). A contributor stays one. */
export async function follow(env, taskId, email, by, role = null) {
  if (!email) return;
  await env.DB.prepare(`INSERT INTO task_followers (task_id, email, added_by, added_at, role) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(task_id, email) DO UPDATE SET role = CASE WHEN excluded.role = 'contributor' THEN 'contributor' ELSE task_followers.role END`)
    .bind(taskId, email, by, nowIso(), role).run();
}

// ---------------------------------------------------------------- create

/**
 * Create a task. body = { project_id?, section_id?, parent_id?, title, description?, assignee?, due_date?, start_date?,
 * priority?, status?, tags?, recurrence?, position?: 'top' | 'bottom', after_id? }.
 * No project_id and no parent: it goes to the person's own list (their personal project, made on first use).
 */
export async function createTask(env, ctx, user, b, { via = [] } = {}) {
  const title = str(b.title, MAX_TITLE);
  if (!title) throw bad('Give the task a name.');
  let projectId = b.project_id ? str(b.project_id, 40) : null;
  let parent = null;
  if (b.parent_id) {
    ({ task: parent } = await taskAccess(env, user, str(b.parent_id, 40), 'edit'));
    if (parent.parent_id) throw bad('Subtasks can’t have subtasks of their own. Use a checklist instead.');
    projectId = parent.project_id;
  }
  if (!projectId) projectId = await personalProjectId(env, user);
  const { project } = await projectAccess(env, user, projectId, 'edit');
  if (project.archived_at || project.trashed_at) throw bad('This project is archived. Restore it to add tasks.');

  let sectionId = b.section_id ? str(b.section_id, 40) : null;
  const { results: secs } = await env.DB.prepare('SELECT id, rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
  secs.sort(byRank);
  if (parent) sectionId = parent.section_id;
  else if (sectionId && !secs.some((s) => s.id === sectionId)) throw bad('That section is not in this project.');
  else if (!sectionId) sectionId = secs.length ? secs[0].id : await addSection(env, projectId, 'Tasks', null);

  // My board: always its owner's; a card added to the Done column is done (and a done one goes there).
  const board = !parent && (await boardOfProject(env, project));
  if (project.is_personal) {
    if (b.assignee && cleanEmails(b.assignee, env)[0] !== user.email) throw bad(MINE_ONLY);
    b = { ...b, assignee: user.email };
  }
  if (board && board.done_section_id) {
    if (sectionId === board.done_section_id) b = { ...b, status: 'done' };
    else if (b.status === 'done' && !b.section_id) sectionId = board.done_section_id;
  }

  let assignee = b.assignee ? cleanEmails(b.assignee, env)[0] || null : (b.assign_to_me ? user.email : null);
  if (b.assignee && !assignee) throw bad('Pick a Yondr colleague as the assignee.');
  // Ask, don't assign (src/asks.js): someone outside your reporting line gets a request; the task starts unassigned
  // and their date is the one they agree.
  let askTo = null;
  if (assignee && assignee !== user.email) {
    const authority = authorityOf(user, project);
    if (decide(authority.exempt ? null : await lines(env, user), authority, assignee) === 'ask') {
      askTo = { to: assignee, from: authority.email || user.email, due: dateOrNull(b.due_date, 'Due date') };
      assignee = null;
      b = { ...b, due_date: null };
    } else if (!(await assigneeOk(env, project, assignee))) await addAsMember(env, project, assignee, user.email);
  }
  if (assignee && assignee !== user.email && !(await assigneeOk(env, project, assignee))) {
    throw bad('That person can’t see this project yet. Add them to the project first.', { code: 'assignee_no_access' });
  }
  const due = dateOrNull(b.due_date, 'Due date');
  const start = dateOrNull(b.start_date, 'Start date');
  if (start && due && start > due) throw bad('The start date must be on or before the due date.');
  const priority = b.priority ? (PRIORITIES.includes(b.priority) ? b.priority : null) : 'none';
  if (!priority) throw bad('Pick a priority.');
  const status = b.status ? (STATUSES.includes(b.status) ? b.status : null) : 'todo';
  if (!status) throw bad('Pick a status.');
  const rule = b.recurrence ? cleanRule(b.recurrence) : null;
  const effort = 'effort' in b ? effortOrThrow(b.effort) : null;
  // The expert sizes the work (src/asks.js maySize): not someone creating it for another person.
  if (effort != null) {
    const authority = authorityOf(user, project);
    if (!maySize(authority.exempt ? null : await lines(env, user), authority, assignee, { personal: !!project.is_personal })) throw bad(SIZE_RULE, { code: 'expert_sizes' });
  }
  const publish = dateOrNull(b.publish_date, 'Go-live date');
  const channel = cleanChannel(b.channel);

  // Position: the top or bottom of its section (or right after another task).
  const scope = parent
    ? (await env.DB.prepare('SELECT id, rank FROM tasks WHERE parent_id = ? AND trashed_at IS NULL').bind(parent.id).all()).results
    : (await env.DB.prepare('SELECT id, rank FROM tasks WHERE project_id = ? AND section_id = ? AND parent_id IS NULL AND trashed_at IS NULL').bind(projectId, sectionId).all()).results;
  scope.sort(byRank);
  let rank;
  if (b.after_id) {
    const i = scope.findIndex((x) => x.id === b.after_id);
    rank = i < 0 ? rankAfter(scope.length ? scope[scope.length - 1].rank : null) : rankBetween(scope[i].rank, scope[i + 1] && scope[i + 1].rank > scope[i].rank ? scope[i + 1].rank : null);
  } else if (b.position === 'top') rank = rankBefore(scope.length ? scope[0].rank : null);
  else rank = rankAfter(scope.length ? scope[scope.length - 1].rank : null);

  const id = newId();
  const ts = nowIso();
  const done = status === 'done';
  const tags = b.tags ? cleanTags(b.tags) : [];
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO tasks (id, project_id, section_id, parent_id, title, description, assignee_email, start_date, due_date, priority,
      status, rank, recurrence, series_id, completed_at, completed_by, created_by, created_at, updated_at, updated_by, effort, publish_date, channel)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, projectId, sectionId, parent ? parent.id : null, title, str(b.description, MAX_DESC), assignee, start, due, priority, status, rank,
        rule ? JSON.stringify(rule) : null, rule ? id : null, done ? ts : null, done ? user.email : null, user.email, ts, ts, user.email, effort, publish, channel),
    ...tags.map((t) => env.DB.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)').bind(id, t)),
    env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(id, user.email, user.email, ts),
    ...(assignee ? [env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(id, assignee, user.email, ts)] : []),
    env.DB.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').bind(ts, projectId),
  ]);
  if (effort != null) await env.DB.prepare("UPDATE tasks SET effort_source = 'set' WHERE id = ?").bind(id).run();
  // Work that has a person and no size gets the size similar finished work says (src/learn.js).
  if (effort == null && assignee) await quietly('estimate', () => fillEstimate(env, id, capacityFor(env)), null);
  let row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();
  if (b.fields && typeof b.fields === 'object') {
    const { stmts } = await fieldStatements(env, user, row, b.fields, ts);
    if (stmts.length) await env.DB.batch(stmts);
  }
  await logActivity(env, user.email, row, 'created', { ...(parent ? { parent: parent.id } : {}), ...(via.length ? { rule: via[via.length - 1] } : {}) });
  // `quiet`: a request step that waits for an earlier one (src/integrations/requests.js) tells its person when it's
  // their turn (the unblocked alert), not now.
  if (assignee && assignee !== user.email && !b.quiet) {
    await notifyTask(env, ctx, { task: row, kind: assignKind(row), actor: user.email, recipients: [assignee], snippet: row.title });
  }
  if (b.assignee_name && (assignee || askTo)) await rememberPeople(env, [{ email: assignee || askTo.to, name: b.assignee_name }]);
  if (askTo) await createAsk(env, ctx, { from: askTo.from, task: row, project, kind: 'task', to: askTo.to, due: askTo.due, note: str(b.ask_note, 1000) });
  // Automations (section → assignee, assign the creator). Never fails the change.
  if (await quietly('automation', () => afterCreate(env, ctx, user, row, via), false)) row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();
  return (await hydrate(env, [row]))[0];
}

/** The person's own board (My board, src/myboard.js), made on first use: where a task with no project goes. */
export async function personalProjectId(env, user) {
  return (await ensureBoard(env, user)).project_id;
}

export async function addSection(env, projectId, name, afterRank) {
  const { results } = await env.DB.prepare('SELECT rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
  const ranks = results.map((r) => r.rank).sort();
  let rank;
  if (afterRank === undefined || afterRank === null) rank = rankAfter(ranks.length ? ranks[ranks.length - 1] : null);
  else { const next = ranks.find((r) => r > afterRank); rank = rankBetween(afterRank, next || null); }
  const id = newId();
  await env.DB.prepare('INSERT INTO sections (id, project_id, name, rank, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, projectId, str(name, 80) || 'Untitled section', rank, nowIso()).run();
  return id;
}

// ---------------------------------------------------------------- change

const FIELD_COLUMNS = { title: 'title', description: 'description', assignee: 'assignee_email', start_date: 'start_date', due_date: 'due_date', priority: 'priority', status: 'status',
  effort: 'effort', publish_date: 'publish_date', channel: 'channel' };

/**
 * Change a task. Only the fields sent change (two people editing different fields never overwrite each other).
 * body = { title?, description?, assignee?, start_date?, due_date?, priority?, status?, tags?, recurrence?,
 *          section_id?, rank? }.
 */
/** A task given to someone while it is in Review asks them to review it (an ask: emailed, src/emailrule.js);
 * any other assignment is an Inbox item only. */
const assignKind = (row) => (row.status === 'review' ? 'review_request' : 'assigned');

export async function updateTask(env, ctx, user, id, b, { via = [], by = null } = {}) {
  const { task, project } = await taskAccess(env, user, id, 'edit');
  if (task.trashed_at) throw bad('This task is in the trash. Restore it first.');
  if (project.is_personal) b = await boardRules(env, user, project, task, b);
  const set = {};
  const changes = [];
  if ('title' in b) { const t = str(b.title, MAX_TITLE); if (!t) throw bad('Give the task a name.'); set.title = t; }
  if ('description' in b) set.description = str(b.description, MAX_DESC);
  // Ask, don't assign (src/asks.js): work and dates for someone outside your reporting line become requests.
  const asks = [];
  const authority = authorityOf(user, project);
  const map = authority.exempt ? null : await lines(env, user);
  if ('assignee' in b && !authority.exempt) {
    const a = b.assignee ? cleanEmails(b.assignee, env)[0] || null : null;
    if (a && a !== task.assignee_email && decide(map, authority, a) === 'ask') {
      asks.push({ kind: 'task', to: a, due: 'due_date' in b ? dateOrNull(b.due_date, 'Due date') : task.due_date });
      b = { ...b };
      delete b.assignee;
      delete b.due_date;
      delete b.start_date;
    } else if (!a && task.assignee_email && task.assignee_email !== authority.email && !canDirect(map, authority.email, task.assignee_email)) {
      throw bad('Only the person doing this task, or their manager, can take it off them.', { code: 'not_yours' });
    }
  }
  if (('due_date' in b || 'start_date' in b) && !authority.exempt) {
    const who = 'assignee' in b ? cleanEmails(b.assignee ? [b.assignee] : [], env)[0] || null : task.assignee_email;
    if (who && who !== authority.email && !canDirect(map, authority.email, who)) {
      // Someone else's work: its dates come from their workload (src/fit.js), not from anyone's call (owner, 31 Dec 2026).
      const changes = ('due_date' in b && dateOrNull(b.due_date, 'Due date') !== task.due_date) || ('start_date' in b && dateOrNull(b.start_date, 'Start date') !== task.start_date);
      if (changes) throw bad('Dates on someone else’s work come from their workload. If it has to move, their manager can rebalance it.', { code: 'dates_by_workload' });
    }
  }
  // The asker changing their wished-for date on a request still waiting: the request changes, not the task.
  if ('due_date' in b && !task.assignee_email) {
    const waiting = await openAsk(env, task.id, 'task');
    if (waiting && waiting.from_email === (authority.email || user.email)) {
      await env.DB.prepare('UPDATE task_asks SET due_date = ? WHERE id = ?').bind(dateOrNull(b.due_date, 'Due date'), waiting.id).run();
    }
  }
  if ('assignee' in b) {
    const a = b.assignee ? cleanEmails(b.assignee, env)[0] || null : null;
    if (b.assignee && !a) throw bad('Pick a Yondr colleague as the assignee.');
    if (a && a !== user.email && a !== task.assignee_email && !(await assigneeOk(env, project, a)) && !authority.exempt) await addAsMember(env, project, a, user.email);
    if (a && a !== user.email && a !== task.assignee_email && !(await assigneeOk(env, project, a))) {
      throw bad('That person can’t see this project yet. Add them to the project first.', { code: 'assignee_no_access' });
    }
    set.assignee_email = a;
    if (b.assignee_name && a) await rememberPeople(env, [{ email: a, name: b.assignee_name }]);
  }
  if ('due_date' in b) set.due_date = dateOrNull(b.due_date, 'Due date');
  if ('start_date' in b) set.start_date = dateOrNull(b.start_date, 'Start date');
  const start = 'start_date' in set ? set.start_date : task.start_date;
  const due = 'due_date' in set ? set.due_date : task.due_date;
  if (start && due && start > due) throw bad('The start date must be on or before the due date.');
  if ('priority' in b) { if (!PRIORITIES.includes(b.priority)) throw bad('Pick a priority.'); set.priority = b.priority; }
  if ('effort' in b) {
    const e = effortOrThrow(b.effort);
    const who = 'assignee' in b ? cleanEmails(b.assignee ? [b.assignee] : [], env)[0] || null : task.assignee_email;
    if (e !== task.effort && !maySize(map, authority, who, { personal: !!project.is_personal })) throw bad(SIZE_RULE, { code: 'expert_sizes' });
    set.effort = e;
    // Set by a person (the one doing it, or their manager): it replaces a learned size (src/learn.js).
    if (e !== task.effort || task.effort_source === 'learned') { set.effort_source = e == null ? null : 'set'; set.effort_basis = null; }
  }
  if ('publish_date' in b) set.publish_date = dateOrNull(b.publish_date, 'Go-live date');
  if ('channel' in b) set.channel = cleanChannel(b.channel);
  if ('status' in b) { if (!STATUSES.includes(b.status)) throw bad('Pick a status.'); set.status = b.status; }
  if ('recurrence' in b) {
    const rule = b.recurrence ? cleanRule(b.recurrence) : null;
    if (b.recurrence && !rule) throw bad('That repeat rule isn’t valid.');
    if (rule && (rule.freq === 'monthly' || rule.freq === 'yearly') && !rule.anchor && due) rule.anchor = Number(due.slice(8, 10));
    set.recurrence = rule ? JSON.stringify(rule) : null;
    if (rule && !task.series_id) set.series_id = task.id;
  }
  if ('section_id' in b && b.section_id !== task.section_id) {
    if (task.parent_id) throw bad('Subtasks stay with their parent task.');
    const s = await env.DB.prepare('SELECT id FROM sections WHERE id = ? AND project_id = ? AND archived_at IS NULL').bind(str(b.section_id, 40), task.project_id).first();
    if (!s) throw bad('That section is not in this project.');
    set.section_id = s.id;
  }
  if ('rank' in b) {
    if (!isRank(b.rank)) throw bad('Bad position.');
    set.rank = b.rank;
  } else if (set.section_id) {
    const last = await env.DB.prepare('SELECT MAX(rank) AS r FROM tasks WHERE project_id = ? AND section_id = ? AND parent_id IS NULL AND trashed_at IS NULL').bind(task.project_id, set.section_id).first();
    set.rank = rankAfter(last && last.r ? last.r : null);
  }
  // Status and completion are one fact: Done = completed.
  const ts = nowIso();
  const becameDone = set.status === 'done' && !task.completed_at;
  const reopened = set.status && set.status !== 'done' && task.completed_at;
  if (becameDone) { set.completed_at = ts; set.completed_by = user.email; }
  if (reopened) { set.completed_at = null; set.completed_by = null; }

  for (const [k, col] of Object.entries(FIELD_COLUMNS)) if (col in set && set[col] !== task[col]) changes.push({ field: k, from: task[col], to: set[col] });
  if ('section_id' in set) changes.push({ field: 'section', from: task.section_id, to: set.section_id });
  if ('recurrence' in set && set.recurrence !== task.recurrence) changes.push({ field: 'recurrence', to: parseJson(set.recurrence, null) });

  const stmts = [];
  const cols = Object.keys(set);
  if (cols.length) {
    stmts.push(env.DB.prepare(`UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`)
      .bind(...cols.map((c) => set[c]), ts, user.email, id));
  }
  let tagChange = null;
  if ('tags' in b) {
    const tags = cleanTags(b.tags);
    const { results } = await env.DB.prepare('SELECT tag FROM task_tags WHERE task_id = ?').bind(id).all();
    const had = results.map((r) => r.tag);
    const add = tags.filter((t) => !had.includes(t));
    const remove = had.filter((t) => !tags.includes(t));
    // task_tags is a link table: removing a tag removes the link (scripts/check.mjs allows it).
    stmts.push(...add.map((t) => env.DB.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)').bind(id, t)));
    stmts.push(...remove.map((t) => env.DB.prepare('DELETE FROM task_tags WHERE task_id = ? AND tag = ?').bind(id, t)));
    if (add.length || remove.length) {
      tagChange = { field: 'tags', added: add, removed: remove };
      if (!cols.length) stmts.push(env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, id));
    }
  }
  if (set.assignee_email) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(id, set.assignee_email, user.email, ts));
  let fieldChanges = [];
  if ('fields' in b) {
    const f = await fieldStatements(env, user, task, b.fields, ts);
    fieldChanges = f.changes;
    stmts.push(...f.stmts);
    if (f.stmts.length && !cols.length && !tagChange) stmts.push(env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, id));
  }
  const sendAsks = async (row) => {
    for (const a of asks) await createAsk(env, ctx, { from: authority.email || user.email, task: row, project, kind: a.kind, to: a.to, due: a.due, note: str(b.ask_note, 1000) });
  };
  if (!stmts.length) {
    await sendAsks(task);
    return { task: (await hydrate(env, [task]))[0], changed: false, asked: asks.map((a) => ({ kind: a.kind, to: a.to })) };
  }
  await env.DB.batch(stmts);
  if (set.assignee_email && set.assignee_email !== task.assignee_email && (task.effort == null || task.effort_source === 'learned') && !('effort' in set)) {
    await quietly('estimate', () => fillEstimate(env, id, capacityFor(env)), null);
  }
  const row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();

  // History: one entry per meaningful change (moves within a column are not history). A change made by a rule is
  // recorded as "done automatically by rule X" (action auto, detail.rule).
  const rule = via.length ? via[via.length - 1] : null;
  const log = (action, detail = {}) => logActivity(env, user.email, row, rule ? 'auto' : action, rule ? { ...detail, rule, as: action } : detail);
  for (const c of [...changes, ...fieldChanges]) {
    if (c.field === 'status' && (becameDone || reopened)) continue;
    await log(c.field === 'assignee' ? 'assigned' : c.field === 'section' ? 'moved' : 'changed', c);
  }
  if (tagChange) await log('changed', tagChange);
  if (becameDone) await afterComplete(env, ctx, user, task, row, via);
  if (reopened) await log('reopened');
  // Asks this change answered are closed (a later ask is a new one; src/emailrule.js).
  if ('status' in set || 'assignee_email' in set || becameDone) await quietly('resolve asks', () => resolveAsks(env, row));
  if (set.assignee_email && set.assignee_email !== task.assignee_email && set.assignee_email !== user.email) {
    // `by`: the person whose change made a rule do this (moved to Review → the approver): they asked.
    await notifyTask(env, ctx, { task: row, kind: assignKind(row), actor: user.email, asker: by || user.email, recipients: [set.assignee_email], snippet: row.title });
  }
  // Automations (moved to Review → approver; subtasks done → parent to Review). Never fails the change.
  await quietly('automation', () => afterUpdate(env, ctx, user, task, row, via));
  await sendAsks(row);
  // Sized (or re-dated): if their queue now misses a due date, their manager hears right away, not tomorrow.
  if ((('effort' in set && set.effort !== task.effort) || ('due_date' in set && set.due_date !== task.due_date)) && row.assignee_email) {
    await quietly('risk now', async () => { const { risksFor } = await import('./fit.js'); return risksFor(env, ctx, row.assignee_email); });
  }
  const fresh = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();
  return { task: (await hydrate(env, [fresh || row]))[0], changed: true, next: becameDone ? await nextOf(env, row) : null, asked: asks.map((a) => ({ kind: a.kind, to: a.to })) };
}

/**
 * My board's rules for a change (the Worker enforces them; the page only follows): the assignee is always its owner,
 * and the Done column and "done" are one fact. Moving a card into Done completes it, out of Done reopens it; completing
 * it elsewhere (My Tasks, the panel) moves it to Done, reopening it moves it back to the first column.
 */
async function boardRules(env, user, project, task, b) {
  if ('assignee' in b && b.assignee !== user.email) throw bad(MINE_ONLY);
  const board = task.parent_id ? null : await boardOfProject(env, project);
  const done = board && board.done_section_id;
  if (!done) return b;
  const out = { ...b };
  const toSection = 'section_id' in b && b.section_id !== task.section_id ? b.section_id : null;
  if (toSection) {
    if (toSection === done && !('status' in b)) out.status = 'done';
    else if (toSection !== done && task.section_id === done && task.completed_at && !('status' in b)) out.status = 'todo';
  } else if ('status' in b) {
    if (b.status === 'done' && task.section_id !== done) { out.section_id = done; delete out.rank; }
    else if (b.status !== 'done' && task.section_id === done) {
      const first = await firstOpenColumn(env, task.project_id, done);
      if (first) { out.section_id = first; delete out.rank; }
    }
  }
  return out;
}

async function nextOf(env, row) {
  const fresh = await env.DB.prepare('SELECT recur_next_id FROM tasks WHERE id = ?').bind(row.id).first();
  if (!fresh || !fresh.recur_next_id) return null;
  const n = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(fresh.recur_next_id).first();
  return n ? (await hydrate(env, [n]))[0] : null;
}

/** Complete or reopen. */
export async function completeTask(env, ctx, user, id, done) {
  return updateTask(env, ctx, user, id, { status: done ? 'done' : 'todo' });
}

/** After a task is done: history, the next one of a recurring series, and "you're unblocked". */
async function afterComplete(env, ctx, user, before, row, via = []) {
  await logActivity(env, user.email, row, via.length ? 'auto' : 'completed', via.length ? { rule: via[via.length - 1], as: 'completed' } : {});
  // Rule "done_notify" (on by default): the person who asked for it (created it and gave it to someone else) hears it
  // is done; with its option, everyone following the task too.
  const doneRule = await ruleOn(env, row.project_id, 'done_notify');
  if (doneRule) {
    const to = [];
    if (row.created_by && row.created_by !== user.email && row.assignee_email && row.assignee_email !== row.created_by) to.push(row.created_by);
    if (doneRule.config.followers) {
      const { results: f } = await env.DB.prepare('SELECT email FROM task_followers WHERE task_id = ?').bind(row.id).all();
      to.push(...f.map((x) => x.email).filter((e) => e !== row.assignee_email));
    }
    if (to.length) await notifyTask(env, ctx, { task: row, kind: 'completed', actor: user.email, recipients: to, snippet: row.title });
  }
  if (row.recurrence && !row.recur_next_id) await createNext(env, user, row);
  // Tasks that were waiting only for this one are unblocked: tell their assignees.
  const { results } = await env.DB.prepare(`SELECT t.* FROM task_deps d JOIN tasks t ON t.id = d.task_id
    WHERE d.blocked_by = ? AND t.completed_at IS NULL AND t.trashed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM task_deps d2 JOIN tasks b ON b.id = d2.blocked_by WHERE d2.task_id = t.id AND b.completed_at IS NULL AND b.trashed_at IS NULL)`).bind(row.id).all();
  for (const t of results) {
    if (t.assignee_email && t.assignee_email !== user.email && (await ruleOn(env, t.project_id, 'unblocked_notify'))) {
      await notifyTask(env, ctx, { task: t, kind: 'unblocked', actor: user.email, recipients: [t.assignee_email], snippet: `“${row.title}” is done` });
    }
  }
}

/** The next task of a recurring series. Claims recur_next_id first, so a double completion makes only one. */
export async function createNext(env, user, row) {
  const rule = parseJson(row.recurrence, null);
  if (!rule) return null;
  const from = row.due_date || todayIn('UTC');
  const due = nextDue(rule, from);
  if (!due) return null;
  const start = row.start_date && row.due_date ? addDays(due, -(Math.round((Date.parse(row.due_date) - Date.parse(row.start_date)) / 86400000))) : null;
  const id = newId();
  const claim = await env.DB.prepare('UPDATE tasks SET recur_next_id = ? WHERE id = ? AND recur_next_id IS NULL').bind(id, row.id).run();
  if (!claim.meta || claim.meta.changes !== 1) return null;
  const ts = nowIso();
  // On My board the next one waits in the first column, not in Done.
  const doneCol = row.parent_id ? null : await env.DB.prepare('SELECT 1 AS x FROM personal_boards WHERE done_section_id = ?').bind(row.section_id || '').first();
  if (doneCol) row = { ...row, section_id: (await firstOpenColumn(env, row.project_id, row.section_id)) || row.section_id };
  const { results: siblings } = await env.DB.prepare('SELECT id, rank FROM tasks WHERE project_id = ? AND section_id IS ? AND parent_id IS ? AND trashed_at IS NULL')
    .bind(row.project_id, row.section_id, row.parent_id).all();
  siblings.sort(byRank);
  const i = siblings.findIndex((s) => s.id === row.id);
  const rank = i >= 0 && siblings[i + 1] && siblings[i + 1].rank > siblings[i].rank ? rankBetween(siblings[i].rank, siblings[i + 1].rank) : rankAfter(siblings.length ? siblings[siblings.length - 1].rank : null);
  const [tags, followers, checklist] = await env.DB.batch([
    env.DB.prepare('SELECT tag FROM task_tags WHERE task_id = ?').bind(row.id),
    env.DB.prepare('SELECT email FROM task_followers WHERE task_id = ?').bind(row.id),
    env.DB.prepare('SELECT text, rank FROM checklist_items WHERE task_id = ? AND archived_at IS NULL').bind(row.id),
  ]);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO tasks (id, project_id, section_id, parent_id, title, description, assignee_email, start_date, due_date, priority,
      status, rank, recurrence, series_id, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, row.project_id, row.section_id, row.parent_id, row.title, row.description, row.assignee_email, start, due, row.priority, rank,
        row.recurrence, row.series_id || row.id, row.created_by, ts, ts, user.email),
    ...tags.results.map((t) => env.DB.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)').bind(id, t.tag)),
    ...followers.results.map((f) => env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(id, f.email, user.email, ts)),
    ...checklist.results.map((c) => env.DB.prepare('INSERT INTO checklist_items (id, task_id, text, done, rank, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)').bind(newId(), id, c.text, c.rank, user.email, ts)),
  ]);
  const next = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();
  await logActivity(env, user.email, next, 'created', { recurring_from: row.id });
  return next;
}

/** Put a task (and its subtasks) in the trash, or take it out. Nothing is ever hard-deleted. */
export async function trashTask(env, user, id, trash) {
  const { task } = await taskAccess(env, user, id, 'edit');
  const ts = nowIso();
  if (trash) {
    if (task.trashed_at) return { ok: true };
    await env.DB.prepare('UPDATE tasks SET trashed_at = ?, trashed_by = ?, updated_at = ?, updated_by = ? WHERE id = ? OR (parent_id = ? AND trashed_at IS NULL)')
      .bind(ts, user.email, ts, user.email, id, id).run();
    await logActivity(env, user.email, task, 'trashed');
  } else {
    if (!task.trashed_at) return { ok: true };
    // Subtasks trashed together with their parent come back with it.
    await env.DB.prepare('UPDATE tasks SET trashed_at = NULL, trashed_by = NULL, updated_at = ?, updated_by = ? WHERE id = ? OR (parent_id = ? AND trashed_at = ?)')
      .bind(ts, user.email, id, id, task.trashed_at).run();
    await logActivity(env, user.email, task, 'restored');
  }
  return { ok: true };
}

// ---------------------------------------------------------------- followers, dependencies, checklist

/**
 * A task's contributors and followers (owner, 2 Jan 2027).
 *   { follow: true|false }                 yourself, as a follower (anyone who can see the task, followers included)
 *   { add: [...], role: 'follower' }       anyone at Yondr, to watch (sees this task and its updates, changes nothing);
 *                                          anyone who can see the task may add them
 *   { add: [...], role: 'contributor' }    doing the work: yourself, or someone in your reporting line, is added; anyone
 *                                          else gets a request to help, which they accept, pass on or decline
 *   { remove: [...] }                      (people who can edit the task; anyone may remove themselves)
 */
export async function setFollowers(env, ctx, user, id, b) {
  const access = await taskAccess(env, user, id, 'view').catch((e) => followerAccess(env, user, id, e));
  const { task } = access;
  const ts = nowIso();
  if ('follow' in b) {
    if (b.follow) await follow(env, id, user.email, user.email, 'follower');
    else await env.DB.prepare('DELETE FROM task_followers WHERE task_id = ? AND email = ?').bind(id, user.email).run();
    return { ok: true };
  }
  const project = access.project;
  if (project.is_personal && (b.add || []).some((e) => e !== user.email)) throw bad('Your board is just for you: it has no contributors or followers.');
  const add = cleanEmails(b.add || [], env);
  const remove = cleanEmails(b.remove || [], env);
  const role = b.role === 'contributor' ? 'contributor' : 'follower';
  const canEdit = access.level !== 'follow' && atLeastLevel(access.level, 'edit');
  const added = [];
  const asked = [];
  if (role === 'contributor') {
    if (!canEdit) throw forbidden('Only people working on this task can add contributors.');
    const map = await lines(env, user);
    for (const e of add) {
      if (e === user.email || canDirect(map, user.email, e)) {
        if (e !== user.email) await addAsMember(env, project, e, user.email);
        await follow(env, id, e, user.email, 'contributor');
        added.push(e);
      } else {
        await createAsk(env, ctx, { from: user.email, task, project, kind: 'help', to: e, note: b.note || '' });
        asked.push(e);
      }
    }
    const others = added.filter((e) => e !== user.email);
    if (others.length) await notifyTask(env, ctx, { task, kind: 'assigned', actor: user.email, recipients: others, snippet: `Contributing: ${task.title}` });
  } else {
    for (const e of add) { await follow(env, id, e, user.email, 'follower'); added.push(e); }
    const others = added.filter((e) => e !== user.email);
    if (others.length) await notifyTask(env, ctx, { task, kind: 'following', actor: user.email, recipients: others, snippet: task.title });
  }
  for (const e of remove) {
    if (e !== user.email && !canEdit) throw forbidden('Only people working on this task can remove others.');
    await env.DB.prepare('DELETE FROM task_followers WHERE task_id = ? AND email = ?').bind(id, e).run();
  }
  if (Array.isArray(b.names)) await rememberPeople(env, b.names);
  if (added.length || remove.length) {
    await env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, id).run();
    await logActivity(env, user.email, task, role === 'contributor' ? 'contributors' : 'collaborators', { added, removed: remove });
  }
  return { ok: true, added, asked };
}

/** "Blocked by": add or remove a dependency. No cycles. */
export async function setDependency(env, user, id, blockedBy, on) {
  const { task, project } = await taskAccess(env, user, id, 'edit');
  const other = str(blockedBy, 40);
  if (other === id) throw bad('A task can’t wait for itself.');
  const boardRule = 'Tasks on your board don’t wait for other tasks.';
  if (on && project.is_personal) throw bad(boardRule);
  if (on) {
    const { project: otherProject } = await taskAccess(env, user, other, 'view');
    if (otherProject.is_personal) throw bad(boardRule);
    // Refuse a cycle: walk what `other` waits for; if we reach `id`, adding it would loop.
    const seen = new Set();
    let frontier = [other];
    while (frontier.length) {
      if (frontier.includes(id)) throw bad('That would make the two tasks wait for each other.');
      frontier.forEach((f) => seen.add(f));
      const q = frontier.map(() => '?').join(',');
      const { results } = await env.DB.prepare(`SELECT blocked_by FROM task_deps WHERE task_id IN (${q})`).bind(...frontier).all();
      frontier = results.map((r) => r.blocked_by).filter((x) => !seen.has(x));
      if (seen.size > 500) break;
    }
    await env.DB.prepare('INSERT OR IGNORE INTO task_deps (task_id, blocked_by, created_by, created_at) VALUES (?, ?, ?, ?)').bind(id, other, user.email, nowIso()).run();
    await logActivity(env, user.email, task, 'blocked_by', { task: other });
  } else {
    // task_deps is a link table (scripts/check.mjs allows removing a link).
    await env.DB.prepare('DELETE FROM task_deps WHERE task_id = ? AND blocked_by = ?').bind(id, other).run();
    await logActivity(env, user.email, task, 'unblocked_by', { task: other });
  }
  await env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(nowIso(), user.email, id).run();
  return { ok: true };
}

export async function addChecklistItem(env, user, taskId, b) {
  const { task } = await taskAccess(env, user, taskId, 'edit');
  const text = str(b.text, 300);
  if (!text) throw bad('Write the checklist item.');
  const last = await env.DB.prepare('SELECT MAX(rank) AS r FROM checklist_items WHERE task_id = ? AND archived_at IS NULL').bind(taskId).first();
  const item = { id: newId(), text, done: false, rank: rankAfter(last && last.r ? last.r : null) };
  await env.DB.prepare('INSERT INTO checklist_items (id, task_id, text, done, rank, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)')
    .bind(item.id, taskId, text, item.rank, user.email, nowIso()).run();
  await env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(nowIso(), user.email, task.id).run();
  return item;
}

export async function updateChecklistItem(env, user, itemId, b) {
  const item = await env.DB.prepare('SELECT * FROM checklist_items WHERE id = ? AND archived_at IS NULL').bind(itemId).first();
  if (!item) throw notFound('Checklist item not found.');
  const { task } = await taskAccess(env, user, item.task_id, 'edit');
  const ts = nowIso();
  if (b.archive) {
    await env.DB.prepare('UPDATE checklist_items SET archived_at = ? WHERE id = ?').bind(ts, itemId).run();
  } else {
    const text = 'text' in b ? str(b.text, 300) : item.text;
    if (!text) throw bad('Write the checklist item.');
    const done = 'done' in b ? (b.done ? 1 : 0) : item.done;
    const rank = 'rank' in b ? (isRank(b.rank) ? b.rank : null) : item.rank;
    if (!rank) throw bad('Bad position.');
    await env.DB.prepare('UPDATE checklist_items SET text = ?, done = ?, rank = ?, done_by = ?, done_at = ? WHERE id = ?')
      .bind(text, done, rank, done ? user.email : null, done ? ts : null, itemId).run();
  }
  await env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, task.id).run();
  if (b.done) await quietly('automation', () => afterChecklist(env, null, user, task.id));
  return { ok: true };
}

// ---------------------------------------------------------------- My Tasks, filters, search

/** Open tasks assigned to me in every project I can see, plus the ones I completed in the last 7 days. */
export async function myTasks(env, user) {
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const [projects, { results }, prefs] = await Promise.all([
    visibleProjects(env, user),
    env.DB.prepare(`SELECT * FROM tasks WHERE assignee_email = ? AND trashed_at IS NULL AND (completed_at IS NULL OR completed_at > ?)
      ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date, rank LIMIT 1000`).bind(user.email, since).all(),
    getPrefs(env, user.email),
  ]);
  // My board's tasks are listed too ("My board" tag), unless the person turned that off in Settings.
  const ok = new Map(projects.filter((p) => prefs.board_in_my_tasks !== false || !p.is_personal).map((p) => [p.id, p]));
  const rows = results.filter((t) => ok.has(t.project_id) && !ok.get(t.project_id).archived_at);
  const tasks = await hydrate(env, rows);
  return {
    tasks,
    projects: projects.filter((p) => tasks.some((t) => t.project_id === p.id)).map((p) => ({ id: p.id, name: p.name, color: p.color, is_personal: !!p.is_personal, level: p.level })),
    board_in_my_tasks: prefs.board_in_my_tasks !== false,
    server_time: nowIso(),
  };
}

/**
 * Tasks across every project I can see, filtered. q = { assignee: 'me' | email, due: 'overdue' | 'today' | 'week' |
 * 'none', priority, tag, status, done: 'open' | 'done' | 'all', text, project_id, workspace_id }, today = YYYY-MM-DD.
 */
export async function queryTasks(env, user, q = {}, today = todayIn('UTC')) {
  const projects = (await visibleProjects(env, user, { workspaceId: q.workspace_id || null })).filter((p) => !p.archived_at);
  let ids = projects.map((p) => p.id);
  if (q.project_id) ids = ids.filter((i) => i === q.project_id);
  if (!ids.length) return { tasks: [], projects: [] };
  const where = ['t.trashed_at IS NULL'];
  const args = [];
  const done = q.done || 'open';
  if (done === 'open') where.push('t.completed_at IS NULL');
  else if (done === 'done') where.push('t.completed_at IS NOT NULL');
  if (q.assignee === 'me') { where.push('t.assignee_email = ?'); args.push(user.email); }
  else if (q.assignee === 'none') where.push('t.assignee_email IS NULL');
  else if (q.assignee) { where.push('t.assignee_email = ?'); args.push(String(q.assignee).toLowerCase()); }
  if (q.due === 'overdue') { where.push('t.due_date < ?'); args.push(today); }
  else if (q.due === 'today') { where.push('t.due_date = ?'); args.push(today); }
  else if (q.due === 'week') { where.push('t.due_date >= ? AND t.due_date <= ?'); args.push(today, addDays(today, 7)); }
  else if (q.due === 'none') where.push('t.due_date IS NULL');
  if (q.priority && PRIORITIES.includes(q.priority)) { where.push('t.priority = ?'); args.push(q.priority); }
  if (q.status && STATUSES.includes(q.status)) { where.push('t.status = ?'); args.push(q.status); }
  if (q.tag) { where.push('EXISTS (SELECT 1 FROM task_tags g WHERE g.task_id = t.id AND g.tag = ?)'); args.push(String(q.tag).toLowerCase()); }
  if (q.text) {
    const like = `%${String(q.text).slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push("(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')");
    args.push(like, like);
  }
  const out = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT t.* FROM tasks t WHERE t.project_id IN (${chunk.map(() => '?').join(',')}) AND ${where.join(' AND ')}
      ORDER BY CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date, t.rank LIMIT 500`).bind(...chunk, ...args).all();
    out.push(...results);
  }
  const tasks = await hydrate(env, out.slice(0, 500));
  const used = new Set(tasks.map((t) => t.project_id));
  return { tasks, projects: projects.filter((p) => used.has(p.id)).map((p) => ({ id: p.id, name: p.name, color: p.color, is_personal: !!p.is_personal, level: p.level })) };
}

/** Search: tasks (title/description) and projects by name. */
export async function search(env, user, text) {
  const t = String(text || '').trim();
  if (t.length < 2) return { tasks: [], projects: [] };
  const [{ tasks, projects: taskProjects }, projects] = await Promise.all([
    queryTasks(env, user, { text: t, done: 'all' }),
    visibleProjects(env, user),
  ]);
  const lc = t.toLowerCase();
  return {
    tasks: tasks.slice(0, 50),
    task_projects: taskProjects,
    projects: projects.filter((p) => !p.is_personal && p.name.toLowerCase().includes(lc)).slice(0, 20).map((p) => ({ id: p.id, name: p.name, color: p.color, archived: !!p.archived_at })),
  };
}

/**
 * Move a task (with its subtasks) to another project: edit rights on both; the assignee must be able to see the new
 * project. It goes to the end of `section_id` there (or its first section). Custom field values stay stored (fields
 * belong to a project), so moving it back brings them back.
 */
export async function moveTaskToProject(env, ctx, user, id, projectId, { sectionId = null, rank = null } = {}) {
  const { task, project: from } = await taskAccess(env, user, id, 'edit');
  if (task.trashed_at) throw bad('This task is in the trash. Restore it first.');
  if (task.parent_id) throw bad('Subtasks move with their parent task.');
  const to = str(projectId, 40);
  if (to === task.project_id) return { task: (await hydrate(env, [task]))[0], changed: false };
  const { project } = await projectAccess(env, user, to, 'edit');
  if (project.is_personal) throw bad('Project tasks stay in their projects: nothing is moved onto a personal board.');
  if (project.archived_at || project.trashed_at || project.is_template) throw bad('That project is archived. Restore it to add tasks.');
  if (task.assignee_email && task.assignee_email !== user.email && !(await assigneeOk(env, project, task.assignee_email))) {
    throw bad('The assignee can’t see that project. Add them to it first, or change the assignee.', { code: 'assignee_no_access' });
  }
  const { results: secs } = await env.DB.prepare('SELECT id, rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(to).all();
  secs.sort(byRank);
  let section = sectionId && secs.some((s) => s.id === sectionId) ? sectionId : secs.length ? secs[0].id : await addSection(env, to, 'Tasks', null);
  if (!section) section = secs[0].id;
  let r = rank && isRank(rank) ? rank : null;
  if (!r) {
    const last = await env.DB.prepare('SELECT MAX(rank) AS r FROM tasks WHERE project_id = ? AND section_id = ? AND parent_id IS NULL AND trashed_at IS NULL').bind(to, section).first();
    r = rankAfter(last && last.r ? last.r : null);
  }
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare('UPDATE tasks SET project_id = ?, section_id = ?, rank = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(to, section, r, ts, user.email, id),
    env.DB.prepare('UPDATE tasks SET project_id = ?, section_id = ?, updated_at = ?, updated_by = ? WHERE parent_id = ?').bind(to, section, ts, user.email, id),
    env.DB.prepare('UPDATE projects SET updated_at = ? WHERE id IN (?, ?)').bind(ts, to, task.project_id),
  ]);
  const row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();
  await logActivity(env, user.email, row, 'moved_project', { from: task.project_id, from_name: from.name, to, to_name: project.name });
  return { task: (await hydrate(env, [row]))[0], changed: true };
}
