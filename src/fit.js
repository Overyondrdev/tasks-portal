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
import { todayIn } from '../public/js/dates.js';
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
async function capacityOf(env, email) {
  const ws = await getSetting(env, 'requests_workspace_id').catch(() => null);
  if (!ws) return DEFAULT_CAPACITY;
  const c = await capacity(env, ws);
  return Number(c.people[email]) || c.default || DEFAULT_CAPACITY;
}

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
export async function workloadRisks(env, ctx) {
  const map = await lines(env, null);
  let flagged = 0;
  for (const [email] of map) {
    if (!inMarketing(map, email)) continue;
    const work = await openWork(env, email);
    if (!work.length) continue;
    const queue = schedule(work, { today: today(), capacity: await capacityOf(env, email), isWorkingDay });
    const manager = chainAbove(map, email)[0] || null;
    for (const q of queue.filter((x) => x.late)) {
      const claim = await env.DB.prepare('INSERT OR IGNORE INTO task_risks (task_id, due_date, finish, flagged_at) VALUES (?, ?, ?, ?)').bind(q.id, q.due_date, q.finish, nowIso()).run();
      if (!claim.meta || claim.meta.changes !== 1) continue;
      const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(q.id).first();
      const who = map.get(email)?.name || email;
      await quietly('risk alert', () => notifyTask(env, ctx, { task, kind: 'at_risk', actor: 'workload', asker: 'workload',
        recipients: [manager || email], snippet: `${who}’s work reaches this on ${q.finish}, after its due date ${q.due_date}. Move work or hand it to someone with room.` }));
      flagged++;
    }
  }
  return flagged;
}
