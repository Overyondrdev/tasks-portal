// Ask, don't assign (owner, 31 Dec 2026): "individuals can't be mandating work for people that aren't under them. If
// someone is a direct report then they can mandate work, other than that, it's a request."
//
//   You may give work and dates to anyone under you in your reporting line (skip levels too; src/lines.js). For anyone
//   else, "Assign" sends a request (task_asks, kind 'task'): nothing is theirs until they accept, with the date they
//   agree. A new date on someone else's task is a date request (kind 'date'). The person can accept, suggest another
//   date (then the asker decides), pass it on, or decline with a reason. Work given by someone above you is never a
//   request, so it can't be declined: "Can't make this date" sends a date request back up instead.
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

export const ASK_STATUSES = ['pending', 'accepted', 'declined', 'passed', 'withdrawn'];
const OPEN = 'pending';

/** Whose authority a change carries: a person, the project's owner (automations), or none needed (integrations). */
export function authorityOf(user, project) {
  if (user && (user.integration || user.seed)) return { exempt: true };
  if (user && user.system) return { email: (project && (project.owner_email || project.created_by)) || null };
  return { email: user ? user.email : null };
}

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
 * Send a request. kind 'task': take this task (by `due`, the date the asker would like). kind 'date': move this task's
 * due date to `due`. One open request of a kind per task: a new one replaces the earlier (withdrawn).
 */
export async function createAsk(env, ctx, { from, task, project, kind, to, due = null, note = '', passedFrom = null }) {
  if (!['task', 'date'].includes(kind)) throw bad('Unknown request.');
  if (!to || to === from) throw bad('Pick someone else to ask.');
  if (due && !isIsoDate(due)) throw bad('Pick a date like 2027-01-15.');
  if (kind === 'date' && !due) throw bad('Pick the date you’d like.');
  const ts = nowIso();
  const prev = await openAsk(env, task.id, kind);
  const id = newId();
  await env.DB.batch([
    ...(prev ? [env.DB.prepare("UPDATE task_asks SET status = 'withdrawn', answered_at = ?, answered_by = ? WHERE id = ?").bind(ts, from, prev.id)] : []),
    env.DB.prepare(`INSERT INTO task_asks (id, task_id, kind, from_email, to_email, due_date, note, status, passed_from, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(id, task.id, kind, from, to, due, str(note, 1000), passedFrom, ts),
  ]);
  if (prev) await closeEmails(env, task.id, prev.to_email);
  await letSee(env, project, to, from);
  await logTask(env, from, task, kind === 'task' ? 'asked' : 'date_asked', { to, due });
  await notifyTask(env, ctx, { task, kind: kind === 'task' ? 'task_request' : 'date_request', actor: from, asker: from, recipients: [to], snippet: note || task.title });
  return id;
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
      AND event IN ('task_request', 'date_request', 'ask_counter') AND resolved_at IS NULL`).bind(nowIso(), taskId, recipient).run();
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
  if (ask.kind === 'task') {
    await env.DB.batch([
      env.DB.prepare('UPDATE tasks SET assignee_email = ?, due_date = COALESCE(?, due_date), updated_at = ?, updated_by = ? WHERE id = ?').bind(ask.to_email, due, ts, by, task.id),
      env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(task.id, ask.to_email, by, ts),
    ]);
  } else {
    await env.DB.prepare('UPDATE tasks SET due_date = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(due, ts, by, task.id).run();
  }
  return env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(task.id).first();
}

/**
 * Answer a request. action:
 *   accept   (the person, or someone above them)  optional due_date (their own date; default the one asked for)
 *   suggest  (the person, or someone above them)  due_date: a date they can do; then the asker decides
 *   take     (the asker)                          accept the suggested date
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
  const done = (status, extra = {}) => env.DB.prepare(`UPDATE task_asks SET status = ?, answered_at = ?, answered_by = ?, reason = COALESCE(?, reason),
    counter_due = COALESCE(?, counter_due) WHERE id = ? AND status = 'pending'`).bind(status, ts, user.email, extra.reason || null, extra.counter || null, ask.id).run();
  const date = b.due_date ? String(b.due_date) : null;
  if (date && !isIsoDate(date)) throw bad('Pick a date like 2027-01-15.');
  const forWho = user.email !== ask.to_email ? { on_behalf_of: ask.to_email } : {};

  if (action === 'accept' && answerer) {
    const due = date || ask.counter_due || ask.due_date;
    if (ask.kind === 'date' && !due) throw bad('Pick the date.');
    const r = await done('accepted');
    if (!r.meta || r.meta.changes !== 1) throw bad('This request was already answered.');
    const row = await applyAccepted(env, ask, due, user.email);
    await logTask(env, user.email, row, ask.kind === 'task' ? 'ask_accepted' : 'date_accepted', { due, ...forWho });
    await closeEmails(env, ask.task_id, ask.to_email);
    await notifyTask(env, ctx, { task: row, kind: 'ask_answered', actor: user.email, recipients: [ask.from_email], snippet: `Accepted${due ? `, due ${due}` : ''}: ${row.title}` });
    return { ok: true, status: 'accepted' };
  }
  if (action === 'suggest' && answerer) {
    if (!date) throw bad('Pick the date you can do.');
    await env.DB.prepare("UPDATE task_asks SET counter_due = ?, answered_by = ? WHERE id = ? AND status = 'pending'").bind(date, user.email, ask.id).run();
    await closeEmails(env, ask.task_id, ask.to_email);
    await logTask(env, user.email, task, 'date_suggested', { due: date, ...forWho });
    await notifyTask(env, ctx, { task, kind: 'ask_counter', actor: user.email, asker: user.email, recipients: [ask.from_email], snippet: `Suggests ${date} instead: ${task.title}` });
    return { ok: true, status: 'pending', counter_due: date };
  }
  if (action === 'take' && asker) {
    if (!ask.counter_due) throw bad('There’s no suggested date to take.');
    const r = await done('accepted');
    if (!r.meta || r.meta.changes !== 1) throw bad('This request was already answered.');
    const row = await applyAccepted(env, ask, ask.counter_due, user.email);
    await logTask(env, user.email, row, 'ask_accepted', { due: ask.counter_due });
    await closeEmails(env, ask.task_id, ask.from_email);
    await notifyTask(env, ctx, { task: row, kind: 'ask_answered', actor: user.email, recipients: [ask.to_email], snippet: `Agreed: ${ask.counter_due}. ${row.title}` });
    return { ok: true, status: 'accepted' };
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

/**
 * "Can't make this date": the person doing a task asks for another due date. It goes to whoever gave it to them if
 * they're above them, else to their manager. Pure request: the date changes only if it's accepted.
 */
export async function askForDate(env, ctx, user, taskId, b = {}) {
  const { task, project } = await taskAccess(env, user, str(taskId, 40), 'view');
  if (task.assignee_email !== user.email) throw bad('Only the person doing the task can ask for a new date.');
  const map = await lines(env, user);
  const giver = await env.DB.prepare("SELECT actor FROM activity WHERE task_id = ? AND action IN ('assigned', 'ask_passed') ORDER BY created_at DESC LIMIT 1").bind(task.id).first();
  const above = chainAbove(map, user.email);
  const to = giver && above.includes(giver.actor) ? giver.actor : above[0];
  if (!to) throw bad('Nobody is set as your manager yet, so change the date yourself.');
  const due = b.due_date ? String(b.due_date) : null;
  const id = await createAsk(env, ctx, { from: user.email, task, project, kind: 'date', to, due, note: str(b.note, 1000) });
  return { ok: true, ask: id, to };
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
    id: a.id, kind: a.kind, status: a.status, from: a.from_email, to: a.to_email, due_date: a.due_date, counter_due: a.counter_due, note: a.note,
    reason: a.reason, answered_by: a.answered_by, created_at: a.created_at, answered_at: a.answered_at,
    task: { id: a.task_id, title: a.title, project_id: a.project_id, project_name: a.project_name, due_date: a.task_due, done: !!a.completed_at },
    from_name: names.get(a.from_email) || null, to_name: names.get(a.to_email) || null,
  });
  return { mine: mine.map(shape), sent: sent.map(shape), team: theirs.map(shape), manages: team.length };
}

/** The open requests on one task (the task panel shows them). */
export async function asksOn(env, taskId) {
  const { results } = await env.DB.prepare("SELECT * FROM task_asks WHERE task_id = ? AND status = 'pending' ORDER BY created_at").bind(taskId).all();
  return results.map((a) => ({ id: a.id, kind: a.kind, from: a.from_email, to: a.to_email, due_date: a.due_date, counter_due: a.counter_due, note: a.note, created_at: a.created_at }));
}

