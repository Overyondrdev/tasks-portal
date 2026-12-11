// Project status updates (weekly On track / At risk / Off track with a short note), the draft written from the week's
// activity, the Portfolio (every project's latest status, owner, progress and next due date) and the weekly reminder
// to project owners on their chosen day (an Inbox item through src/inbox.js, never an email).
//
// The draft is deterministic: it only counts and names what the activity log and the tasks say (done, added, in
// review, overdue, next due). No AI, so nothing is invented; the person edits it before posting.
import { projectAccess, visibleProjects, workspaceAccess } from './access.js';
import { bad, notFound } from './http.js';
import { notifyProject } from './inbox.js';
import { namesFor } from './people.js';
import { prefsFor } from './prefs.js';
import { addDays, dueLabel, hourIn, todayIn, weekday } from '../public/js/dates.js';
import { newId, nowIso, str } from './util.js';

export const STATUSES = ['on_track', 'at_risk', 'off_track'];
export const STATUS_WORDS = { on_track: 'On track', at_risk: 'At risk', off_track: 'Off track' };

const shapeUpdate = (u) => ({ id: u.id, project_id: u.project_id, status: u.status, note: u.note, created_by: u.created_by, created_at: u.created_at, edited_at: u.edited_at });

export async function listUpdates(env, user, projectId) {
  const { level } = await projectAccess(env, user, projectId);
  const { results } = await env.DB.prepare('SELECT * FROM status_updates WHERE project_id = ? AND trashed_at IS NULL ORDER BY created_at DESC LIMIT 52').bind(projectId).all();
  const names = await namesFor(env, results.map((r) => r.created_by));
  return { updates: results.map(shapeUpdate), names: Object.fromEntries(names), can_post: level === 'edit' || level === 'manage' };
}

/** Post an update (anyone who can edit the project). */
export async function postUpdate(env, user, projectId, b) {
  const { project } = await projectAccess(env, user, projectId, 'edit');
  if (project.is_personal) throw bad('Your own list has no status updates.');
  if (!STATUSES.includes(b.status)) throw bad('Pick On track, At risk or Off track.');
  const note = str(b.note, 4000);
  const u = { id: newId(), project_id: projectId, status: b.status, note, created_by: user.email, created_at: nowIso(), edited_at: null };
  await env.DB.prepare('INSERT INTO status_updates (id, project_id, status, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(u.id, projectId, u.status, note, user.email, u.created_at).run();
  await env.DB.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').bind(u.created_at, projectId).run();
  return u;
}

/** Edit or remove your own update (or any, as a project admin). */
export async function changeUpdate(env, user, id, b) {
  const u = await env.DB.prepare('SELECT * FROM status_updates WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  if (!u) throw notFound('Update not found.');
  const { level } = await projectAccess(env, user, u.project_id, 'edit');
  if (u.created_by !== user.email && level !== 'manage') throw notFound('Update not found.');
  if (b.trash) { await env.DB.prepare('UPDATE status_updates SET trashed_at = ? WHERE id = ?').bind(nowIso(), id).run(); return { ok: true }; }
  const status = 'status' in b ? b.status : u.status;
  if (!STATUSES.includes(status)) throw bad('Pick On track, At risk or Off track.');
  const note = 'note' in b ? str(b.note, 4000) : u.note;
  const ts = nowIso();
  await env.DB.prepare('UPDATE status_updates SET status = ?, note = ?, edited_at = ? WHERE id = ?').bind(status, note, ts, id).run();
  return { ...shapeUpdate(u), status, note, edited_at: ts };
}

// ---------------------------------------------------------------- the draft

const list = (titles, max = 3) => {
  const q = titles.map((t) => `“${t}”`);
  return q.length <= max ? q.join(', ') : `${q.slice(0, max).join(', ')} and ${q.length - max} more`;
};

/**
 * Pure: a factual summary of a project's week. facts = { done: [titles], added, review: [titles], overdue: [{ title,
 * due }], next: [{ title, due }], comments }. Returns { status (suggested), note }.
 */
export function draftFrom(facts, today) {
  const lines = [];
  lines.push(facts.done.length ? `Done this week (${facts.done.length}): ${list(facts.done)}.` : 'Nothing was marked done this week.');
  if (facts.added) lines.push(`${facts.added} new ${facts.added === 1 ? 'task' : 'tasks'} added.`);
  if (facts.review.length) lines.push(`In review (${facts.review.length}): ${list(facts.review)}.`);
  if (facts.overdue.length) lines.push(`Overdue (${facts.overdue.length}): ${list(facts.overdue.map((t) => `${t.title}, due ${dueLabel(t.due, today)}`))}.`);
  if (facts.next.length) lines.push(`Next due: ${list(facts.next.map((t) => `${t.title}, ${dueLabel(t.due, today)}`))}.`);
  if (facts.comments) lines.push(`${facts.comments} ${facts.comments === 1 ? 'comment' : 'comments'} on tasks this week.`);
  const urgentLate = facts.overdue.filter((t) => t.priority === 'high' || t.priority === 'urgent').length;
  const status = facts.overdue.length >= 3 || urgentLate ? 'off_track' : facts.overdue.length ? 'at_risk' : 'on_track';
  return { status, note: lines.join('\n') };
}

/** "Draft from this week's activity": the facts from the last 7 days, then draftFrom(). Nothing is saved. */
export async function draftUpdate(env, user, projectId, today = todayIn('UTC')) {
  await projectAccess(env, user, projectId, 'edit');
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString();
  const [done, added, review, overdue, next, comments] = await env.DB.batch([
    env.DB.prepare('SELECT title FROM tasks WHERE project_id = ? AND trashed_at IS NULL AND completed_at >= ? ORDER BY completed_at DESC LIMIT 50').bind(projectId, since),
    env.DB.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND trashed_at IS NULL AND created_at >= ?').bind(projectId, since),
    env.DB.prepare("SELECT title FROM tasks WHERE project_id = ? AND trashed_at IS NULL AND completed_at IS NULL AND status = 'review' AND parent_id IS NULL ORDER BY due_date LIMIT 20").bind(projectId),
    env.DB.prepare('SELECT title, due_date AS due, priority FROM tasks WHERE project_id = ? AND trashed_at IS NULL AND completed_at IS NULL AND due_date < ? ORDER BY due_date LIMIT 20').bind(projectId, today),
    env.DB.prepare('SELECT title, due_date AS due FROM tasks WHERE project_id = ? AND trashed_at IS NULL AND completed_at IS NULL AND due_date >= ? AND due_date <= ? AND parent_id IS NULL ORDER BY due_date LIMIT 3').bind(projectId, today, addDays(today, 14)),
    env.DB.prepare('SELECT COUNT(*) AS n FROM comments c JOIN tasks t ON t.id = c.task_id WHERE t.project_id = ? AND c.trashed_at IS NULL AND c.created_at >= ?').bind(projectId, since),
  ]);
  const facts = {
    done: done.results.map((r) => r.title), added: added.results[0].n, review: review.results.map((r) => r.title),
    overdue: overdue.results, next: next.results, comments: comments.results[0].n,
  };
  return { ...draftFrom(facts, today), facts, drafted: true };
}

// ---------------------------------------------------------------- the Portfolio

/** Every project in the workspace this person can see: latest status, owner, progress, next due date, overdue. */
export async function portfolio(env, user, workspaceId, today = todayIn('UTC')) {
  await workspaceAccess(env, user, workspaceId);
  const projects = (await visibleProjects(env, user, { workspaceId })).filter((p) => !p.is_personal && !p.archived_at);
  const ids = projects.map((p) => p.id);
  const stats = new Map();
  const latest = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const q = chunk.map(() => '?').join(',');
    const [s, u] = await env.DB.batch([
      env.DB.prepare(`SELECT project_id, COUNT(*) AS total, SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS done,
        SUM(CASE WHEN completed_at IS NULL AND due_date < ? THEN 1 ELSE 0 END) AS overdue,
        MIN(CASE WHEN completed_at IS NULL AND due_date >= ? THEN due_date END) AS next_due
        FROM tasks WHERE project_id IN (${q}) AND trashed_at IS NULL AND parent_id IS NULL GROUP BY project_id`).bind(today, today, ...chunk),
      env.DB.prepare(`SELECT s.* FROM status_updates s WHERE s.project_id IN (${q}) AND s.trashed_at IS NULL
        AND s.created_at = (SELECT MAX(s2.created_at) FROM status_updates s2 WHERE s2.project_id = s.project_id AND s2.trashed_at IS NULL)`).bind(...chunk),
    ]);
    for (const r of s.results) stats.set(r.project_id, r);
    for (const r of u.results) latest.set(r.project_id, shapeUpdate(r));
  }
  const names = await namesFor(env, [...projects.map((p) => p.owner_email), ...[...latest.values()].map((u) => u.created_by)].filter(Boolean));
  const rows = projects.map((p) => {
    const st = stats.get(p.id) || { total: 0, done: 0, overdue: 0, next_due: null };
    return {
      id: p.id, name: p.name, color: p.color, owner: p.owner_email, vertical: p.vertical || null, region: p.region || null,
      progress: { total: st.total, done: st.done || 0 }, overdue: st.overdue || 0, next_due: st.next_due || null,
      latest: latest.get(p.id) || null,
    };
  });
  return { projects: rows, names: Object.fromEntries(names), today };
}

// ---------------------------------------------------------------- the weekly reminder

/**
 * On each project's chosen day, from 9 am in its owner's time zone: an Inbox item for the owner when the project has
 * no status update in the last 6 days. Once per project and date. Never emailed (not "action needed").
 */
export async function statusReminders(env, ctx, now = new Date()) {
  const { results } = await env.DB.prepare(`SELECT id, name, owner_email, created_by, status_day FROM projects
    WHERE status_day IS NOT NULL AND archived_at IS NULL AND trashed_at IS NULL AND is_template = 0 AND is_personal = 0 LIMIT 500`).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((p) => p.owner_email || p.created_by));
  let n = 0;
  for (const p of results) {
    const owner = p.owner_email || p.created_by;
    const pr = prefs.get(owner);
    const day = todayIn(pr.tz, now);
    if (weekday(day) !== Number(p.status_day) || hourIn(pr.tz, now) < 9) continue;
    const recent = await env.DB.prepare('SELECT 1 FROM status_updates WHERE project_id = ? AND trashed_at IS NULL AND created_at >= ? LIMIT 1')
      .bind(p.id, new Date(now.getTime() - 6 * 86400000).toISOString()).first();
    if (recent) continue;
    const r = await env.DB.prepare('INSERT OR IGNORE INTO notify_log (kind, recipient, ref, at) VALUES (?, ?, ?, ?)').bind('status_due', owner, `${p.id}:${day}`, now.toISOString()).run();
    if (!r.meta || r.meta.changes !== 1) continue;
    await notifyProject(env, { project_id: p.id, kind: 'status_due', recipients: [owner], snippet: `Time for this week’s status update on ${p.name}` });
    n++;
  }
  return n;
}

