// Learning sizes and capacity from what really happened (owner, 31 Dec 2026: "we should already know the capacity and
// the size of the task. We know what the person is already working on and we can learn their speed and workload based
// on turnaround times. The system should draw from this data and use it. Additionally, most tasks are repeatable and
// we can learn from similar and repeat tasks.").
//
//   Turnaround: for each finished task (last 180 days), the working days from when its person started it (moved to
//   Doing; else when it became theirs; else when it was made) to done (half a day at least).
//   Size: from similar finished tasks: the same Marketing Requests step of the same request type first (repeat work),
//   else tasks with a similar title (shared words). The person's own history wins when they have two or more, so the
//   estimate carries their speed. The median turnaround becomes effort points at the person's own pace
//   (days × weekly capacity / 5), stored with effort_source 'learned' and the reason (effort_basis).
//   Capacity: the points a person really finishes in a week, the median of the last 8 weeks with work (4 at least).
//   A manager's setting for the person still wins (Workload); with no history, the workspace default.
// Nobody is asked for a size when there's history; the person doing it (or their manager) can still correct it.
import { DEFAULT_CAPACITY, UNSIZED_POINTS } from '../public/js/workload.js';
import { isWorkingDay } from './holidays.js';
import { addDays } from '../public/js/dates.js';
import { nowIso } from './util.js';

const STOP = new Set(['the', 'a', 'an', 'for', 'to', 'of', 'and', 'on', 'in', 'with', 'our', 'new', 'draft', 'final', 'v', 'update', 'updated', 'please', 'from', 'at', 'by', 'it', 'this', 'that', 'is']);
/** A title's meaningful words: lower case, no numbers or dates, no filler. Pure. */
export function words(title) {
  return [...new Set(String(title || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))];
}
/** How alike two titles are: shared words over all words (0…1). Pure. */
export function likeness(a, b) {
  const A = new Set(words(a)); const B = new Set(words(b));
  if (A.size < 2 || B.size < 2) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}
/** Working days from `from` to `to` (dates), at least half a day. Pure. */
export function turnaround(from, to) {
  if (!from || !to || to < from) return 0.5;
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkingDay(d)) n++;
  return Math.max(n - 1, 0) + 0.5; // done the same day it started = half a day
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

let cache = null; // { at, rows } per isolate, 10 minutes
/** Finished work of the last 180 days with its turnaround and what kind of work it was. */
export async function finished(env) {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.rows;
  const since = new Date(Date.now() - 180 * 864e5).toISOString();
  const { results } = await env.DB.prepare(`SELECT t.id, t.title, t.assignee_email AS who, t.effort, t.completed_at, t.created_at,
      (SELECT MIN(a.created_at) FROM activity a WHERE a.task_id = t.id AND a.detail LIKE '%"to":"doing"%') AS started,
      (SELECT MAX(a.created_at) FROM activity a WHERE a.task_id = t.id AND a.action IN ('assigned', 'ask_accepted')) AS given,
      rs.step_key, rl.type_id
    FROM tasks t LEFT JOIN request_step_tasks rs ON rs.task_id = t.id LEFT JOIN request_links rl ON rl.link_id = rs.link_id
    WHERE t.completed_at IS NOT NULL AND t.completed_at > ? AND t.assignee_email IS NOT NULL AND t.trashed_at IS NULL`).bind(since).all();
  const rows = results.map((r) => ({ ...r, days: turnaround(String(r.started || r.given || r.created_at).slice(0, 10), String(r.completed_at).slice(0, 10)) }));
  cache = { at: Date.now(), rows };
  return rows;
}
export function forgetLearned() { cache = null; }

/** What kind of work a task is (for repeat work): its request type and step, if it is a Marketing Requests step. */
async function kindOf(env, taskId) {
  return env.DB.prepare('SELECT rs.step_key, rl.type_id FROM request_step_tasks rs JOIN request_links rl ON rl.link_id = rs.link_id WHERE rs.task_id = ?').bind(taskId).first().catch(() => null);
}

/**
 * How long a task will take, from similar finished work. { days, n, basis, own } or null without history. Pure apart
 * from reading the history.
 */
export async function estimate(env, task, who) {
  const rows = (await finished(env)).filter((r) => r.id !== task.id);
  const kind = await kindOf(env, task.id);
  let matches = kind ? rows.filter((r) => r.step_key && r.step_key === kind.step_key && r.type_id === kind.type_id) : [];
  let basis = matches.length ? 'the same step of the same kind of request' : '';
  if (!matches.length) {
    matches = rows.filter((r) => likeness(r.title, task.title) >= 0.5);
    basis = matches.length ? 'similar tasks' : '';
  }
  if (!matches.length) return null;
  const mine = matches.filter((r) => r.who === who);
  const own = mine.length >= 2;
  const use = own ? mine : matches;
  return { days: median(use.map((r) => r.days)), n: use.length, basis, own };
}

/** Points a person really finishes in a week (median of the last 8 weeks with work; 4 weeks at least), or null. */
export async function learnedCapacity(env, email) {
  const rows = (await finished(env)).filter((r) => r.who === email && new Date(r.completed_at) > new Date(Date.now() - 56 * 864e5));
  const weeks = new Map();
  for (const r of rows) {
    const d = new Date(r.completed_at); const k = `${d.getUTCFullYear()}-${Math.floor((d - new Date(Date.UTC(d.getUTCFullYear(), 0, 1))) / (7 * 864e5))}`;
    weeks.set(k, (weeks.get(k) || 0) + (r.effort == null ? UNSIZED_POINTS : Number(r.effort) || 0));
  }
  if (weeks.size < 4) return null;
  return Math.max(Math.round(median([...weeks.values()]) * 10) / 10, 1);
}

/** Effort points for `days` of work at a person's pace (their weekly capacity over five days). Pure. */
export const pointsFor = (days, capacity = DEFAULT_CAPACITY) => Math.max(1, Math.round((days * capacity) / 5));

/**
 * Give an unsized task the size its history says, for the person doing it (effort_source 'learned', with the reason).
 * Never over a size someone set. Returns the estimate, or null without history.
 */
export async function fillEstimate(env, taskId, capacityFor) {
  const t = await env.DB.prepare('SELECT id, title, assignee_email, effort, effort_source, completed_at FROM tasks WHERE id = ?').bind(taskId).first();
  if (!t || !t.assignee_email || t.completed_at || (t.effort != null && t.effort_source !== 'learned')) return null;
  const est = await estimate(env, t, t.assignee_email);
  if (!est) return null;
  const cap = await capacityFor(t.assignee_email);
  const points = pointsFor(est.days, cap);
  const basis = `${est.own ? 'Their own ' : ''}${est.n} ${est.basis}${est.own ? '' : ''}: usually about ${est.days} working ${est.days === 1 ? 'day' : 'days'}`;
  await env.DB.prepare("UPDATE tasks SET effort = ?, effort_source = 'learned', effort_basis = ?, updated_at = ? WHERE id = ? AND (effort IS NULL OR effort_source = 'learned')")
    .bind(points, basis.slice(0, 200), nowIso(), t.id).run();
  return { ...est, points, basis };
}
