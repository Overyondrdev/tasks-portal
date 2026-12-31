// Background jobs, run by the cron trigger (production, every 15 minutes) and, as a backstop, after API requests at
// most every 5 minutes (staging has no cron). A row in `jobs` is claimed first, so two isolates never run a job twice.
//   alerts   due soon (today/tomorrow, in the assignee's time zone) and overdue, once per task and due date
//   emails   the email rule (src/emailrule.js): asks waiting for their hour, mentions 10 minutes on (bundled, capped)
//   reminders  asks still open after 2 and 5 working days (working hours, Eastern), then overdue
//   digest   the opt-in roundup for everything else, daily or weekly at the person's time (Eastern; never empty)
//   rules    scheduled automations: weekly recurring tasks, start date → Doing (src/automations.js)
//   status   the weekly status-update reminder to project owners on their chosen day (src/status.js)
//   push     desktop notifications (Web Push) for what needs you, bundled, outside quiet hours (src/push.js)
// Slack DMs replace the email for people who chose them, once Slack is connected (src/slack.js, src/emailrule.js).
import { notifyTask } from './inbox.js';
import { automationJobs, ruleOn } from './automations.js';
import { statusReminders } from './status.js';
import { pushPending } from './push.js';
import { notify } from './notify.js';
import { prefsFor } from './prefs.js';
import { askReminders, easternDate, emailKindOf, inSlot, sendPendingEmails, unsubscribeHeaders } from './emailrule.js';
import { addDays, dueLabel, todayIn } from '../public/js/dates.js';
import { nowIso, quietly } from './util.js';
import { workloadRisks } from './fit.js';
import { isWorkingDay } from './holidays.js';

const EVERY_MS = 5 * 60000;
let lastTry = 0;

/** Claim the job named `name` unless it ran in the last `ms` (atomic: one isolate wins). */
async function claim(env, name, ms, now = new Date()) {
  const ts = now.toISOString();
  const before = new Date(now.getTime() - ms + 1000).toISOString();
  await env.DB.prepare('INSERT OR IGNORE INTO jobs (name, ran_at) VALUES (?, ?)').bind(name, '1970-01-01T00:00:00.000Z').run();
  const r = await env.DB.prepare('UPDATE jobs SET ran_at = ? WHERE name = ? AND ran_at < ?').bind(ts, name, before).run();
  return !!(r.meta && r.meta.changes === 1);
}

/** After an API request: at most every 5 minutes per isolate, and only one isolate at a time does the work. */
export function maybeRunJobs(env, ctx) {
  if (Date.now() - lastTry < EVERY_MS) return;
  lastTry = Date.now();
  const work = quietly('jobs', async () => { if (await claim(env, 'tick', EVERY_MS)) await runJobs(env, ctx); });
  if (ctx && ctx.waitUntil) ctx.waitUntil(work);
}
export function resetJobsCache() { lastTry = 0; }

export async function runJobs(env, ctx, now = new Date()) {
  const out = {};
  out.alerts = await quietly('alerts', () => dueAlerts(env, ctx, now), 0);
  out.escalations = await quietly('escalations', () => leadEscalations(env, ctx, now), 0);
  out.risks = await quietly('workload risks', () => riskCheck(env, ctx, now), 0);
  out.emails = await quietly('emails', () => sendPendingEmails(env, now), 0);
  out.reminders = await quietly('reminders', () => askReminders(env, ctx, now), 0);
  out.digests = await quietly('digest', () => digests(env, now), 0);
  out.rules = await quietly('rules', () => automationJobs(env, ctx, now), {});
  out.status = await quietly('status', () => statusReminders(env, ctx, now), 0);
  out.push = await quietly('push', () => pushPending(env, now), 0);
  return out;
}

/** Working days (weekends, US federal holidays and Christmas to New Year excluded; src/holidays.js) after a request
 * step's due date before its team's lead is told (Marketing Requests flows.js). */
export const LEAD_ESCALATION_DAYS = 3;
const workingDaysAfter = (from, to) => {
  let n = 0;
  for (let d = new Date(`${from}T00:00:00Z`); ; ) {
    d = new Date(d.getTime() + 86400000);
    if (d.toISOString().slice(0, 10) > to) return n;
    if (isWorkingDay(d.toISOString().slice(0, 10))) n++;
  }
};

/** A request step LEAD_ESCALATION_DAYS working days late and still open: its team's lead gets it in their Inbox, once. */
/** The daily workload check (src/fit.js): at most every 6 hours, so a manager hears before work is late. */
export async function riskCheck(env, ctx, now = new Date()) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'risks_at'").first().catch(() => null);
  if (row && now.getTime() - Date.parse(row.value) < 6 * 3600_000) return 0;
  await env.DB.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('risks_at', ?, 'jobs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(now.toISOString(), now.toISOString()).run();
  return workloadRisks(env, ctx);
}

export async function leadEscalations(env, ctx, now = new Date()) {
  const today = todayIn('America/New_York', now);
  const { results } = await env.DB.prepare(`SELECT t.*, e.email AS lead FROM task_escalations e JOIN tasks t ON t.id = e.task_id JOIN projects p ON p.id = t.project_id
    WHERE e.sent_at IS NULL AND t.completed_at IS NULL AND t.trashed_at IS NULL AND t.due_date IS NOT NULL AND t.due_date < ?
    AND p.archived_at IS NULL AND p.trashed_at IS NULL LIMIT 500`).bind(today).all();
  let n = 0;
  for (const t of results) {
    if (workingDaysAfter(t.due_date, today) < LEAD_ESCALATION_DAYS) continue;
    const r = await env.DB.prepare('UPDATE task_escalations SET sent_at = ? WHERE task_id = ? AND sent_at IS NULL').bind(nowIso(), t.id).run();
    if (!r.meta || r.meta.changes !== 1) continue;
    await notifyTask(env, ctx, { task: t, kind: 'overdue', actor: null, recipients: [t.lead], snippet: `${LEAD_ESCALATION_DAYS} working days late (was due ${t.due_date})${t.assignee_email ? `, with ${t.assignee_email}` : ''}` });
    n++;
  }
  return n;
}

/** "Due soon" and "overdue" for open, assigned tasks due between 3 days ago and 2 days ahead. */
export async function dueAlerts(env, ctx, now = new Date()) {
  const utc = todayIn('UTC', now);
  const { results } = await env.DB.prepare(`SELECT t.*, p.owner_email AS project_owner FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.completed_at IS NULL AND t.trashed_at IS NULL AND t.assignee_email IS NOT NULL AND t.due_date >= ? AND t.due_date <= ?
    AND p.archived_at IS NULL AND p.trashed_at IS NULL AND p.is_template = 0 LIMIT 2000`).bind(addDays(utc, -3), addDays(utc, 2)).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((t) => t.assignee_email));
  let n = 0;
  for (const t of results) {
    const p = prefs.get(t.assignee_email);
    const today = todayIn(p.tz, now);
    const kind = t.due_date < today ? 'overdue' : t.due_date <= addDays(today, 1) ? 'due_soon' : null;
    if (!kind) continue;
    // The project's "overdue_alert" rule (on by default) decides the overdue alert; its option adds the project owner.
    const rule = kind === 'overdue' ? await ruleOn(env, t.project_id, 'overdue_alert') : null;
    if (kind === 'overdue' && !rule) continue;
    // Once per task, due date and kind (notify_log), whoever runs it.
    const r = await env.DB.prepare('INSERT OR IGNORE INTO notify_log (kind, recipient, ref, at) VALUES (?, ?, ?, ?)').bind(kind, t.assignee_email, `${t.id}:${t.due_date}`, nowIso()).run();
    if (!r.meta || r.meta.changes !== 1) continue;
    const to = [t.assignee_email];
    if (rule && rule.config.owner && t.project_owner && t.project_owner !== t.assignee_email) to.push(t.project_owner);
    await notifyTask(env, ctx, { task: t, kind, actor: null, recipients: to, snippet: kind === 'overdue' ? `Was due ${dueLabel(t.due_date, today)}` : `Due ${dueLabel(t.due_date, today).toLowerCase()}` });
    n++;
  }
  return n;
}

// Asks and mentions: src/emailrule.js (the platform's email rule). Re-exported for the tests and the staging tools.
export { sendPendingEmails };

/**
 * The roundup for everything else (opt-in, Email settings): daily at the person's hour (Eastern, 8:00–18:00; working
 * days only unless they say otherwise) or weekly on their day and hour. Lists what's new in their Inbox since the last
 * one (assignments, replies, due dates…; not asks or mentions, which have their own emails) plus their tasks due today
 * and overdue. Nothing to say: no email.
 */
export async function digests(env, now = new Date()) {
  // other_mode daily/weekly, or a stored daily digest from before the Email settings (it maps to a daily roundup).
  const { results } = await env.DB.prepare(`SELECT email, data FROM prefs WHERE json_extract(data, '$.other_mode') IN ('daily', 'weekly')
    OR (json_extract(data, '$.other_mode') IS NULL AND (json_extract(data, '$.digest') = 1 OR json_extract(data, '$.digest') = 'true'))`).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((r) => r.email));
  const day = easternDate(now);
  const messages = [];
  for (const { email } of results) {
    const p = prefs.get(email);
    if (p.other_mode === 'off' || !inSlot(p, p.other_mode, now)) continue;
    const r = await env.DB.prepare('INSERT OR IGNORE INTO notify_log (kind, recipient, ref, at) VALUES (?, ?, ?, ?)').bind('digest', email, day, now.toISOString()).run();
    if (!r.meta || r.meta.changes !== 1) continue;
    const prev = await env.DB.prepare("SELECT MAX(at) AS at FROM notify_log WHERE kind = 'digest' AND recipient = ? AND ref < ?").bind(email, day).first();
    const since = prev && prev.at ? prev.at : new Date(now.getTime() - (p.other_mode === 'weekly' ? 7 : 1) * 86400000).toISOString();
    const today = todayIn(p.tz, now);
    const [{ results: due }, { results: all }] = await Promise.all([
      env.DB.prepare(`SELECT t.id, t.title, t.due_date FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.assignee_email = ? AND t.completed_at IS NULL
        AND t.trashed_at IS NULL AND p.archived_at IS NULL AND p.trashed_at IS NULL AND t.due_date IS NOT NULL AND t.due_date <= ? ORDER BY t.due_date LIMIT 20`).bind(email, today).all(),
      env.DB.prepare(`SELECT n.task_id, n.project_id, n.kinds, n.last_kind, n.snippet, t.title AS task_title, pr.name AS project_name FROM notifications n
        LEFT JOIN tasks t ON t.id = n.task_id LEFT JOIN projects pr ON pr.id = n.project_id
        WHERE n.recipient = ? AND n.read_at IS NULL AND n.archived_at IS NULL AND n.updated_at > ? AND (t.trashed_at IS NULL)
        ORDER BY n.updated_at DESC LIMIT 60`).bind(email, since).all(),
    ]);
    // Everything else: asks and mentions have their own emails (or their own roundup).
    const fresh = all.filter((n) => JSON.parse(n.kinds || '[]').some((k) => !emailKindOf(k))).slice(0, 20);
    if (!due.length && !fresh.length) continue; // empty summaries are never sent
    const dueIds = new Set(due.map((t) => t.id));
    const overdue = due.filter((t) => t.due_date < today).length;
    const items = [
      ...fresh.filter((n) => !dueIds.has(n.task_id)).map((n) => ({ label: n.task_title || n.project_name || 'Yondr Tasks', note: SUMMARY_LINE[n.last_kind] ? `${SUMMARY_LINE[n.last_kind]}${n.snippet && n.snippet !== n.task_title ? `: ${n.snippet.slice(0, 120)}` : ''}` : n.snippet.slice(0, 140), path: n.task_id ? `/t/${n.task_id}` : `/p/${n.project_id}` })),
      ...due.map((t) => ({ label: t.title, note: t.due_date < today ? `Overdue (was due ${dueLabel(t.due_date, today)})` : 'Due today', path: `/t/${t.id}` })),
    ].slice(0, 20);
    const parts = [fresh.length ? `${fresh.length} new in your Inbox` : null, due.length - overdue ? `${due.length - overdue} due today` : null, overdue ? `${overdue} overdue` : null].filter(Boolean);
    const word = p.other_mode === 'weekly' ? 'weekly' : 'daily';
    messages.push({
      to: email, kind: 'summary', ref: day,
      subject: `Your ${word} roundup: ${parts.join(', ')}`,
      title: word === 'weekly' ? 'Your week in Yondr Tasks' : 'Your day in Yondr Tasks', intro: `${parts.join(', ')}.`.replace(/^./, (c) => c.toUpperCase()),
      items, path: '/inbox', cta: 'Open your Inbox', why: `You’re getting this because you chose a ${word} roundup for everything else in Email settings.`,
      headers: await unsubscribeHeaders(env, email, 'summary'),
    });
  }
  await notify(env, messages);
  return messages.length;
}

const SUMMARY_LINE = { assigned: 'Assigned to you', mentioned: 'You were mentioned', comment: 'New reply', due_soon: 'Due soon', overdue: 'Overdue', unblocked: 'Ready to start',
  completed: 'Done', status_due: 'Status update due', request_delivered: 'Request delivered', review_request: 'Review it', changes_requested: 'Changes requested',
  ask_overdue: 'Still waiting for you', ask_unanswered: 'Your ask is unanswered', assign_request: 'Asked to assign it', task_request: 'Asked for help', at_risk: 'Won’t make its date', ask_answered: 'Request answered', joined: 'Joined your workflow', dates_moved: 'Dates moved', blocker_moved: 'Check its dates' };
