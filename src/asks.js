// Ask, don't assign (owner, 31 Dec 2026): "individuals can't be mandating work for people that aren't under them. If
// someone is a direct report then they can mandate work, other than that, it's a request."
//
//   You may give work to anyone under you in your reporting line (skip levels too; src/lines.js). For anyone else,
//   "Assign" sends a request (task_asks, kind 'task'): nothing is theirs until they accept. Dates are never someone's
//   call (owner, 31 Dec 2026: "dates should be based on time and workload"): the asker says when they need it, the
//   system works out when the person can really finish (src/fit.js), and that is the due date once they accept. The
//   person can accept, pass it on, or decline with a reason. Work given by someone above you can't be declined.
//   Their managers see these on the Requests page (My team) and can answer for them.
//   Marketing Requests' steps, the Asset Library and staging's sample data assign directly (an approved request is the
//   go-ahead); automations act for the project's owner.
import { notifyTask } from './inbox.js';
import { taskAccess } from './access.js';
import { bad, forbidden, notFound } from './http.js';
import { isIsoDate } from '../public/js/dates.js';
import { canDirect, chainAbove, lines, under } from './lines.js';
import { cleanEmails, newId, nowIso, str } from './util.js';
import { namesFor } from './people.js';
import { capacityFor, fit } from './fit.js';
import { estimate, pointsFor } from './learn.js';

export const ASK_STATUSES = ['pending', 'accepted', 'declined', 'passed', 'withdrawn'];
const OPEN = 'pending';

/** Whose authority a change carries: a person, the project's owner (automations), or none needed (integrations). */
export function authorityOf(user, project) {
  if (user && (user.integration || user.seed)) return { exempt: true };
  if (user && user.system) return { email: (project && (project.owner_email || project.created_by)) || null };
  return { email: user ? user.email : null };
}

/**
 * Who may say how big a task is (owner, 31 Dec 2026, a platform rule: "The expert will determine the effort and time.
 * The managers will see the data and then determine if that is correct and therefore adjust the system."): the person
 * doing it, or someone above them adjusting it. Never the person asking for it. Unassigned work isn't sized yet
 * (except your own My board). Integrations and staging's sample data are exempt (their steps carry the team's own
 * estimates). Pure apart from the lines.
 */
export function maySize(map, authority, assignee, { personal = false } = {}) {
  if (authority.exempt || personal) return true;
  if (!assignee) return false;
  return assignee === authority.email || canDirect(map, authority.email, assignee);
}
export const SIZE_RULE = 'Only the person doing this task says how big it is (their manager can adjust it).';

/**
 * Should `target` get this work directly, or as a request? 'self' | 'assign' | 'ask'. Pure apart from reading the
 * reporting lines (`map`).
 */
export function decide(map, authority, target) {
  if (!target) return 'assign';
  if (authority.exempt) return 'assign';
  if (authority.email === target) return 'self';
  return canDirect(map, authority.email, target) ? 'assign' : 'ask';
}

/** Make someone a member of the project so they can see the task they're asked about (an ask needs them to see it). */
async function letSee(env, project, email, by) {
  if (project.is_personal) return;
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'member', ?, ?)
      ON CONFLICT(project_id, email) DO NOTHING`).bind(project.id, email, by, ts),
    env.DB.prepare("INSERT OR IGNORE INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, 'guest', ?, ?)").bind(project.workspace_id, email, by, ts),
    // Invited back: an earlier removal no longer applies.
    env.DB.prepare('DELETE FROM project_removed WHERE project_id = ? AND email = ?').bind(project.id, email),
  ]);
}

/** The pending ask of this kind on a task, if any. */
export async function openAsk(env, taskId, kind) {
  return env.DB.prepare('SELECT * FROM task_asks WHERE task_id = ? AND kind = ? AND status = ? ORDER BY created_at DESC LIMIT 1').bind(taskId, kind, OPEN).first();
}

/**
 * Send a request to take this task. `due`: when the asker needs it; the person's workload gives the real date
 * (plan_due). One open request per task: a new one replaces the earlier (withdrawn).
 */
export async function createAsk(env, ctx, { from, task, project, kind, to, due = null, note = '', passedFrom = null }) {
  // 'task': take the task on (it becomes theirs); 'help': help do it (they join its contributors; owner, 2 Jan 2027).
  if (kind !== 'task' && kind !== 'help') throw bad('Unknown request.');
  if (!to || to === from) throw bad('Pick someone else to ask.');
  if (due && !isIsoDate(due)) throw bad('Pick a date like 2027-01-15.');
  // When they can really finish it, from their workload (not anyone's guess).
  const plan = await fit(env, to, { effort: task.effort, needed: due, exclude: task.id });
  const ts = nowIso();
  const prev = await openAsk(env, task.id, kind);
  const id = newId();
  await env.DB.batch([
    ...(prev ? [env.DB.prepare("UPDATE task_asks SET status = 'withdrawn', answered_at = ?, answered_by = ? WHERE id = ?").bind(ts, from, prev.id)] : []),
    env.DB.prepare(`INSERT INTO task_asks (id, task_id, kind, from_email, to_email, due_date, plan_due, note, status, passed_from, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(id, task.id, kind, from, to, due, plan.finish, str(note, 1000), passedFrom, ts),
  ]);
  if (prev) await closeEmails(env, task.id, prev.to_email);
  await letSee(env, project, to, from);
  await logTask(env, from, task, 'asked', { to, due, plan: plan.finish });
  await notifyTask(env, ctx, { task, kind: 'task_request', actor: from, asker: from, recipients: [to], snippet: note || (kind === 'help' ? `Help with: ${task.title}` : task.title) });
  return id;
}

/** Someone joins a task's contributors (doing the work with the assignee). */
async function addContributor(env, taskId, email, by) {
  await env.DB.prepare(`INSERT INTO task_followers (task_id, email, added_by, added_at, role) VALUES (?, ?, ?, ?, 'contributor')
    ON CONFLICT(task_id, email) DO UPDATE SET role = 'contributor'`).bind(taskId, email, by, nowIso()).run();
}

async function logTask(env, actor, task, action, detail) {
  try {
    await env.DB.prepare('INSERT INTO activity (task_id, project_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(task.id, task.project_id, actor, action, JSON.stringify(detail), nowIso()).run();
  } catch { /* history is a nicety */ }
}

/** Answered or withdrawn: its emails and reminders stop (src/emailrule.js). */
async function closeEmails(env, taskId, recipient) {
  try {
    await env.DB.prepare(`UPDATE email_queue SET resolved_at = ? WHERE task_id = ? AND recipient = ? AND kind = 'ask'
      AND event IN ('task_request') AND resolved_at IS NULL`).bind(nowIso(), taskId, recipient).run();
  } catch { /* the queue may not have the row */ }
}

/** Who may answer for the person asked: them, or anyone above them (their manager's view). */
function mayAnswer(map, user, ask) {
  return user.email === ask.to_email || chainAbove(map, ask.to_email).includes(user.email);
}

/** The task's new state once an ask is accepted (direct writes: the acceptance is the authority). */
async function applyAccepted(env, ask, due, by) {
  const ts = nowIso();
  const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(ask.task_id).first();
  if (!task || task.trashed_at) throw notFound('That task is gone.');
  await env.DB.batch([
    env.DB.prepare('UPDATE tasks SET assignee_email = ?, due_date = COALESCE(?, due_date), updated_at = ?, updated_by = ? WHERE id = ?').bind(ask.to_email, due, ts, by, task.id),
    env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(task.id, ask.to_email, by, ts),
  ]);
  return env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(task.id).first();
}

/**
 * Answer a request. action:
 *   accept   (the person, or someone above them)  effort required (the expert's size); due on the date their workload
 *                                                  gives (src/fit.js), worked out now
 *   decline  (the person, or someone above them)  reason required
 *   pass     (the person, or someone above them)  to: someone better placed (a request from the original asker,
 *                                                  or straight to them when the one passing manages them)
 *   withdraw (the asker)
 */
export async function answerAsk(env, ctx, user, id, b = {}) {
  const ask = await env.DB.prepare('SELECT * FROM task_asks WHERE id = ?').bind(str(id, 40)).first();
  if (!ask) throw notFound('Request not found.');
  const map = await lines(env, user);
  const asker = user.email === ask.from_email;
  const answerer = mayAnswer(map, user, ask);
  if (!asker && !answerer) throw notFound('Request not found.');
  if (ask.status !== OPEN) throw bad('This request was already answered.');
  const { task, project } = await taskAccess(env, user, ask.task_id, 'view').catch(async (e) => {
    // A manager answering for their report may not be on the project: they still answer, by the reporting line.
    if (!answerer) throw e;
    const t = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(ask.task_id).first();
    const p = t && (await env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(t.project_id).first());
    if (!t || !p) throw notFound('Request not found.');
    return { task: t, project: p };
  });
  const action = String(b.action || '');
  const ts = nowIso();
  const done = (status, extra = {}) => env.DB.prepare(`UPDATE task_asks SET status = ?, answered_at = ?, answered_by = ?, reason = COALESCE(?, reason)
    WHERE id = ? AND status = 'pending'`).bind(status, ts, user.email, extra.reason || null, ask.id).run();
  const forWho = user.email !== ask.to_email ? { on_behalf_of: ask.to_email } : {};

  if (action === 'accept' && answerer && ask.kind === 'help') {
    // Helping: they join the task's contributors; the task stays with its assignee and its dates don't move.
    const r = await done('accepted');
    if (!r.meta || r.meta.changes !== 1) throw bad('This request was already answered.');
    await addContributor(env, task.id, ask.to_email, user.email);
    await logTask(env, user.email, task, 'ask_accepted', { help: true, ...forWho });
    await closeEmails(env, ask.task_id, ask.to_email);
    await notifyTask(env, ctx, { task, kind: 'ask_answered', actor: user.email, recipients: [ask.from_email], snippet: `Helping with: ${task.title}` });
    return { ok: true, status: 'accepted', contributor: ask.to_email };
  }
  if (action === 'accept' && answerer) {
    // The expert says how big it is (or their manager, answering for them); the due date follows from their workload.
    // The size: what they say, else what similar finished work says (src/learn.js); asked only without history.
    let effort = b.effort == null || b.effort === '' ? null : Number(b.effort);
    let learned = null;
    if (effort === null) {
      const est = await estimate(env, task, ask.to_email);
      if (est) { learned = est; effort = pointsFor(est.days, await capacityFor(env)(ask.to_email)); }
    }
    if (effort === null || !Number.isFinite(effort) || effort < 0 || effort > 100) throw bad('There’s no history for work like this yet: say how big it is, and its date follows.', { code: 'size_needed' });
    const plan = await fit(env, ask.to_email, { effort, needed: ask.due_date, exclude: task.id });
    const r = await done('accepted');
    if (!r.meta || r.meta.changes !== 1) throw bad('This request was already answered.');
    await env.DB.prepare('UPDATE tasks SET effort = ?, effort_source = ?, effort_basis = ? WHERE id = ?')
      .bind(effort, learned ? 'learned' : 'set', learned ? `${learned.n} ${learned.basis}: usually about ${learned.days} working days` : null, task.id).run();
    const row = await applyAccepted(env, ask, plan.finish, user.email);
    await logTask(env, user.email, row, 'ask_accepted', { due: plan.finish, needed: ask.due_date, effort, ...forWho });
    await closeEmails(env, ask.task_id, ask.to_email);
    const late = ask.due_date && plan.finish > ask.due_date;
    await notifyTask(env, ctx, { task: row, kind: 'ask_answered', actor: user.email, recipients: [ask.from_email],
      snippet: late ? `Taken; their work reaches it on ${plan.finish}, after your ${ask.due_date}.` : `Taken: due ${plan.finish}. ${row.title}` });
    return { ok: true, status: 'accepted', due_date: plan.finish, late: !!late };
  }
  if (action === 'decline' && answerer) {
    const reason = str(b.reason, 500);
    if (!reason) throw bad('Say why, in a few words.');
    await done('declined', { reason });
    await logTask(env, user.email, task, 'ask_declined', { reason, ...forWho });
    await closeEmails(env, ask.task_id, ask.to_email);
    await notifyTask(env, ctx, { task, kind: 'ask_answered', actor: user.email, recipients: [ask.from_email], snippet: `Declined: ${reason}` });
    return { ok: true, status: 'declined' };
  }
  if (action === 'pass' && answerer) {
    const to = cleanEmails(b.to ? [b.to] : [], env)[0];
    if (!to || to === ask.to_email) throw bad('Pick someone else at Yondr.');
    await done('passed');
    await closeEmails(env, ask.task_id, ask.to_email);
    await logTask(env, user.email, task, 'ask_passed', { to, ...forWho });
    if (ask.kind === 'help' && canDirect(map, user.email, to)) {
      await addContributor(env, task.id, to, user.email);
      await notifyTask(env, ctx, { task, kind: 'assigned', actor: user.email, recipients: [to], snippet: `Contributing: ${task.title}` });
      return { ok: true, status: 'passed', contributor: to };
    }
    if (ask.kind === 'task' && canDirect(map, user.email, to)) {
      // The person passing it manages them: it's theirs now (a manager's call), with the date asked for.
      const row = await applyAccepted(env, { ...ask, to_email: to }, ask.due_date, user.email);
      await notifyTask(env, ctx, { task: row, kind: 'assigned', actor: user.email, recipients: [to], snippet: row.title });
      await notifyTask(env, ctx, { task: row, kind: 'ask_answered', actor: user.email, recipients: [ask.from_email], snippet: `Passed to a teammate: ${row.title}` });
      return { ok: true, status: 'passed', assigned: to };
    }
    const nid = await createAsk(env, ctx, { from: ask.from_email, task, project, kind: ask.kind, to, due: ask.due_date, note: ask.note, passedFrom: ask.id });
    return { ok: true, status: 'passed', ask: nid };
  }
  if (action === 'withdraw' && asker) {
    await done('withdrawn');
    await closeEmails(env, ask.task_id, ask.to_email);
    await logTask(env, user.email, task, 'ask_withdrawn', {});
    return { ok: true, status: 'withdrawn' };
  }
  throw forbidden('You can’t do that with this request.');
}

/** Requests for the Requests page: asked of me, I asked, and (managers) asked of my team. */
export async function listAsks(env, user) {
  const map = await lines(env, user);
  const team = under(map, user.email);
  const q = (where, ...args) => env.DB.prepare(`SELECT a.*, t.title, t.project_id, t.assignee_email, t.due_date AS task_due, t.completed_at, p.name AS project_name
    FROM task_asks a JOIN tasks t ON t.id = a.task_id JOIN projects p ON p.id = t.project_id
    WHERE t.trashed_at IS NULL AND ${where} ORDER BY (a.status = 'pending') DESC, a.created_at DESC LIMIT 200`).bind(...args).all().then((r) => r.results);
  const recent = "(a.status = 'pending' OR a.answered_at > ?)";
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const [mine, sent, theirs] = await Promise.all([
    q(`a.to_email = ? AND ${recent}`, user.email, since),
    q(`a.from_email = ? AND ${recent}`, user.email, since),
    team.length ? q(`a.to_email IN (${team.map(() => '?').join(',')}) AND ${recent}`, ...team, since) : Promise.resolve([]),
  ]);
  const names = await namesFor(env, [...mine, ...sent, ...theirs].flatMap((a) => [a.from_email, a.to_email, a.answered_by]).filter(Boolean));
  const shape = (a) => ({
    id: a.id, kind: a.kind, status: a.status, from: a.from_email, to: a.to_email, due_date: a.due_date, plan_due: a.plan_due, note: a.note,
    reason: a.reason, answered_by: a.answered_by, created_at: a.created_at, answered_at: a.answered_at,
    task: { id: a.task_id, title: a.title, project_id: a.project_id, project_name: a.project_name, due_date: a.task_due, done: !!a.completed_at },
    from_name: names.get(a.from_email) || null, to_name: names.get(a.to_email) || null,
  });
  return { mine: mine.map(shape), sent: sent.map(shape), team: theirs.map(shape), manages: team.length };
}

/** The open requests on one task (the task panel shows them). */
export async function asksOn(env, taskId) {
  const { results } = await env.DB.prepare("SELECT * FROM task_asks WHERE task_id = ? AND status = 'pending' ORDER BY created_at").bind(taskId).all();
  return results.map((a) => ({ id: a.id, kind: a.kind, from: a.from_email, to: a.to_email, due_date: a.due_date, plan_due: a.plan_due, note: a.note, created_at: a.created_at }));
}

