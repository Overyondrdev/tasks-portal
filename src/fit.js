// When work will really be done (owner, 31 Dec 2026): "The dates should be based on time and workload and the system
// needs to manage that correctly. If something isn't going to make the deadline then the system should have found
// that first. The user making the time decision means that the system broke."
//
// fit(): when a person can finish a new piece of work, from their open tasks and capacity (public/js/workload.js
// fitFor). Asking for help shows it before anything is sent, with the marketing people who can make the date; an
// accepted request is due on the date this works out, never one someone picks. workloadRisks() (daily, src/jobs.js):
// anyone's queue that will miss a due date is flagged to their manager before it's late.
import { DEFAULT_CAPACITY, fitFor, schedule } from '../public/js/workload.js';
import { isWorkingDay } from './holidays.js';
import { capacity } from './planning.js';
import { chainAbove, inMarketing, lines } from './lines.js';
import { notifyTask } from './inbox.js';
import { getSetting } from './integrations/requests.js';
import { addDays, todayIn } from '../public/js/dates.js';
import { fillEstimate, learnedCapacity } from './learn.js';
import { nowIso, quietly } from './util.js';

export const ZONE = 'America/New_York';
const today = () => todayIn(ZONE);

/** A person's open work (assigned to them, not done, not trashed). */
async function openWork(env, email) {
  const { results } = await env.DB.prepare(`SELECT t.id, t.due_date, t.effort, t.title, t.project_id FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.assignee_email = ? AND t.completed_at IS NULL AND t.trashed_at IS NULL AND p.trashed_at IS NULL AND p.archived_at IS NULL AND p.is_template = 0`).bind(email).all();
  return results;
}

/** Their weekly capacity in points: the marketing workspace's setting for them, else its default. */
/**
 * Their weekly capacity in points and where it comes from: a manager's setting for them (Workload) first, else what
 * they really finish in a week (src/learn.js, the last 8 weeks), else the workspace default.
 */
export async function capacityInfo(env, email) {
  const ws = await getSetting(env, 'requests_workspace_id').catch(() => null);
  const c = ws ? await capacity(env, ws) : { default: DEFAULT_CAPACITY, people: {} };
  if (Number(c.people[email])) return { points: Number(c.people[email]), source: 'set' };
  const learned = await learnedCapacity(env, email).catch(() => null);
  if (learned) return { points: learned, source: 'learned' };
  return { points: c.default || DEFAULT_CAPACITY, source: 'default' };
}
async function capacityOf(env, email) { return (await capacityInfo(env, email)).points; }
export const capacityFor = (env) => (email) => capacityOf(env, email);

/** When can `email` finish `effort` points of new work needed by `needed`? { email, finish, fits }. */
export async function fit(env, email, { effort = null, needed = null, exclude = null } = {}) {
  const work = (await openWork(env, email)).filter((t) => t.id !== exclude);
  const r = fitFor(work, { effort, needed, today: today(), capacity: await capacityOf(env, email), isWorkingDay });
  return { email, ...r };
}

/**
 * GET /api/fit?to=&task=&effort=&needed=: when the person can finish it, and (when they can't make the date, or
 * always for `others=1`) the marketing people who can, earliest first.
 */
export async function fitCheck(env, user, q) {
  let effort = q.effort != null && q.effort !== '' ? Number(q.effort) : null;
  if (effort != null && !(effort >= 0 && effort <= 100)) effort = null;
  const needed = /^\d{4}-\d{2}-\d{2}$/.test(q.needed || '') ? q.needed : null;
  if (q.task && effort == null) {
    const t = await env.DB.prepare('SELECT effort FROM tasks WHERE id = ?').bind(String(q.task).slice(0, 40)).first();
    if (t) effort = t.effort;
  }
  const map = await lines(env, user);
  const to = q.to ? String(q.to).toLowerCase() : null;
  const person = to ? await fit(env, to, { effort, needed, exclude: q.task || null }) : null;
  let others = [];
  if (!person || !person.fits || q.others === '1') {
    const people = [...map.keys()].filter((e) => e !== to && e !== user.email && inMarketing(map, e));
    others = (await Promise.all(people.map((e) => fit(env, e, { effort, needed, exclude: q.task || null }))))
      .sort((a, b) => a.finish.localeCompare(b.finish)).slice(0, 4)
      .map((o) => ({ ...o, name: map.get(o.email)?.name || null }));
  }
  return { person, others, needed, effort };
}

/**
 * Daily: walk each marketing person's queue; a task that will finish after its due date is flagged to their manager
 * (once per task and due date), so the work is moved or handed on before it's late.
 */
/** Daily: give every unsized open task its learned size (src/learn.js), so the dates use it. */
export async function fillEstimates(env) {
  const { results } = await env.DB.prepare('SELECT id FROM tasks WHERE effort IS NULL AND assignee_email IS NOT NULL AND completed_at IS NULL AND trashed_at IS NULL LIMIT 500').all();
  let n = 0;
  for (const r of results) if (await quietly('estimate', () => fillEstimate(env, r.id, capacityFor(env)), null)) n++;
  return n;
}

export async function workloadRisks(env, ctx) {
  await quietly('fill estimates', () => fillEstimates(env), 0);
  const map = await lines(env, null);
  let flagged = 0;
  for (const [email] of map) if (inMarketing(map, email)) flagged += await risksFor(env, ctx, email, map);
  return flagged;
}

/** One person's queue now (after they size or re-date work): late tasks flagged to their manager, once each. */
export async function risksFor(env, ctx, email, map = null) {
  map = map || (await lines(env, null));
  const work = await openWork(env, email);
  if (!work.length) return 0;
  const queue = schedule(work, { today: today(), capacity: await capacityOf(env, email), isWorkingDay });
  const manager = chainAbove(map, email)[0] || null;
  let flagged = 0;
  for (const q of queue.filter((x) => x.late)) {
    const claim = await env.DB.prepare('INSERT OR IGNORE INTO task_risks (task_id, due_date, finish, flagged_at) VALUES (?, ?, ?, ?)').bind(q.id, q.due_date, q.finish, nowIso()).run();
    if (!claim.meta || claim.meta.changes !== 1) continue;
    const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(q.id).first();
    const who = map.get(email)?.name || email;
    await quietly('risk alert', () => notifyTask(env, ctx, { task, kind: 'at_risk', actor: 'workload', asker: 'workload',
      recipients: [manager || email], snippet: `${who}’s work reaches this on ${q.finish}, after its due date ${q.due_date}. Move work or hand it to someone with room.` }));
    flagged++;
  }
  return flagged;
}

// ---------------------------------------------------------------- a person's plate (owner, 31 Dec 2026)
// "What's more useful is for people to understand what's being worked on and why the dates for those tasks matter.
// Things can be adjusted by right responsible parties but allowing people to see the summary of what's on that
// person's plate is a better way to show the workload."

/** Why a task's date matters, in short phrases (go-live, a Marketing Request and who for, what waits on it, priority). */
function whyOf(t, links, waiting) {
  const out = [];
  if (t.publish_date) out.push(`Goes live ${t.publish_date}`);
  const l = links.get(t.project_id);
  if (l) out.push(`${l.request_ref}${l.type_name ? ` ${l.type_name}` : ''}${l.requester_name ? ` for ${l.requester_name}` : ''}${l.due_date ? `, due ${l.due_date}` : ''}`);
  const w = waiting.get(t.id) || 0;
  if (w) out.push(`${w} ${w === 1 ? 'task waits' : 'tasks wait'} on it`);
  if (t.priority === 'urgent' || t.priority === 'high') out.push(t.priority === 'urgent' ? 'Urgent' : 'High priority');
  if (t.project_due && (!t.due_date || t.project_due <= t.due_date)) out.push(`Project due ${t.project_due}`);
  return out;
}

/**
 * GET /api/plate?email=: what's on someone's plate, in the order they'll do it, with when each will really be
 * done and why its date matters; who can change it (their manager, and each project's admins). Work in projects the
 * viewer can't see shows as "Private work" (dates and size only). With effort/needed: where new work would land.
 */
/**
 * For each size, how many working days their finished work (last 120 days) really took: from when they started it
 * (moved to Doing, else when it became theirs) to done. [{ effort, n, avg_days }].
 */
async function sizeHistory(env, email) {
  const since = new Date(Date.now() - 120 * 864e5).toISOString();
  const { results } = await env.DB.prepare(`SELECT t.id, t.effort, t.completed_at, t.created_at,
      (SELECT MIN(a.created_at) FROM activity a WHERE a.task_id = t.id AND a.action IN ('changed', 'auto') AND a.detail LIKE '%"to":"doing"%') AS started,
      (SELECT MAX(a.created_at) FROM activity a WHERE a.task_id = t.id AND a.action IN ('assigned', 'ask_accepted')) AS given
    FROM tasks t WHERE t.assignee_email = ? AND t.completed_at IS NOT NULL AND t.completed_at > ? AND t.effort IS NOT NULL AND t.trashed_at IS NULL`).bind(email, since).all();
  const by = new Map();
  for (const r of results) {
    const from = (r.started || r.given || r.created_at || '').slice(0, 10);
    const to = String(r.completed_at).slice(0, 10);
    if (!from || to < from) continue;
    let n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkingDay(d)) n++;
    const k = Number(r.effort);
    const g = by.get(k) || { effort: k, n: 0, days: 0 };
    g.n++; g.days += Math.max(n, 1);
    by.set(k, g);
  }
  return [...by.values()].sort((a, b) => a.effort - b.effort).map((g) => ({ effort: g.effort, n: g.n, avg_days: Math.round((g.days / g.n) * 10) / 10 }));
}

export async function plate(env, user, email, q = {}) {
  const map = await lines(env, user);
  const { results } = await env.DB.prepare(`SELECT t.id, t.title, t.due_date, t.effort, t.effort_source, t.effort_basis, t.priority, t.publish_date, t.project_id, t.status,
      p.name AS project_name, p.due_date AS project_due, p.privacy, p.is_personal
    FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.assignee_email = ? AND t.completed_at IS NULL AND t.trashed_at IS NULL AND p.trashed_at IS NULL AND p.archived_at IS NULL AND p.is_template = 0`).bind(email).all();
  const { visibleProjects } = await import('./access.js');
  const seen = new Set((await visibleProjects(env, user)).map((p) => p.id));
  const ids = results.map((r) => r.id);
  const pids = [...new Set(results.map((r) => r.project_id))];
  const waiting = new Map();
  const links = new Map();
  if (ids.length) {
    const { results: w } = await env.DB.prepare(`SELECT d.blocked_by AS id, COUNT(*) AS n FROM task_deps d JOIN tasks t ON t.id = d.task_id
      WHERE t.completed_at IS NULL AND t.trashed_at IS NULL AND d.blocked_by IN (${ids.map(() => '?').join(',')}) GROUP BY d.blocked_by`).bind(...ids).all();
    for (const r of w) waiting.set(r.id, r.n);
    const { results: l } = await env.DB.prepare(`SELECT project_id, request_ref, type_name, requester, due_date FROM request_links WHERE project_id IN (${pids.map(() => '?').join(',')})`).bind(...pids).all();
    for (const r of l) links.set(r.project_id, { ...r, requester_name: map.get(r.requester)?.name || null });
  }
  const capInfo = await capacityInfo(env, email);
  const cap = capInfo.points;
  const queue = schedule(results, { today: today(), capacity: cap, isWorkingDay });
  const byId = new Map(results.map((r) => [r.id, r]));
  const mine = email === user.email;
  const items = queue.map((x) => {
    const t = byId.get(x.id);
    const open = mine || (seen.has(t.project_id) && !t.is_personal);
    return open
      ? { id: t.id, title: t.title, project_id: t.project_id, project_name: t.is_personal ? 'My board' : t.project_name, due_date: x.due_date, finish: x.finish, late: x.late, points: x.points, status: t.status, why: whyOf(t, links, waiting),
        size: t.effort == null ? 'unsized' : t.effort_source === 'learned' ? 'learned' : 'set', size_basis: t.effort_source === 'learned' ? t.effort_basis : null }
      : { id: null, title: t.is_personal ? 'Their own to-do' : 'Private work', project_name: null, due_date: x.due_date, finish: x.finish, late: x.late, points: x.points, why: [] };
  });
  const total = items.reduce((n, i) => n + i.points, 0);
  let landing = null;
  if (q.effort != null || q.needed) {
    const effort = q.effort != null && q.effort !== '' ? Number(q.effort) : null;
    const needed = /^\d{4}-\d{2}-\d{2}$/.test(q.needed || '') ? q.needed : null;
    const r = fitFor(results.filter((t) => t.id !== q.task), { effort, needed, today: today(), capacity: cap, isWorkingDay });
    landing = { ...r, after: results.filter((t) => t.id !== q.task && t.due_date && (!needed || t.due_date <= needed)).length };
  }
  const manager = map.get(email)?.manager || null;
  // How long their work really takes, by size (the person and their managers: "The managers will see the data and then
  // determine if that is correct and therefore adjust the system").
  const canSeeData = mine || chainAbove(map, email).includes(user.email) || user.app === 'owner';
  const history = canSeeData ? await sizeHistory(env, email) : null;
  return {
    history,
    person: { email, name: map.get(email)?.name || null, manager, manager_name: manager ? map.get(manager)?.name || null : null },
    capacity: cap, capacity_source: capInfo.source, total_points: total, weeks_of_work: Math.round((total / cap) * 10) / 10,
    late: items.filter((i) => i.late).length, items, landing,
  };
}
