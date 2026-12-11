// Background jobs, run by the cron trigger (production, every 15 minutes) and, as a backstop, after API requests at
// most every 5 minutes (staging has no cron). A row in `jobs` is claimed first, so two isolates never run a job twice.
//   alerts   due soon (today/tomorrow, in the assignee's time zone) and overdue, once per task and due date
//   emails   action-needed Inbox items still unread after their delay, outside quiet hours: one email per person
//   digest   the opt-in daily email at the person's hour (once a day)
//   rules    scheduled automations: weekly recurring tasks, start date → Doing (src/automations.js)
//   status   the weekly status-update reminder to project owners on their chosen day (src/status.js)
//   push     desktop notifications (Web Push) for what needs you, bundled, outside quiet hours (src/push.js)
// Slack DMs replace the email for people who chose them, once Slack is connected (src/slack.js).
import { notifyTask } from './inbox.js';
import { automationJobs, ruleOn } from './automations.js';
import { statusReminders } from './status.js';
import { pushPending } from './push.js';
import { slackDm, slackOn } from './slack.js';
import { appUrl } from './notify.js';
import { notify } from './notify.js';
import { inQuietHours, prefsFor } from './prefs.js';
import { namesFor } from './people.js';
import { addDays, dueLabel, hourIn, todayIn } from '../public/js/dates.js';
import { nowIso, quietly } from './util.js';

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
  out.emails = await quietly('emails', () => sendPendingEmails(env, now), 0);
  out.digests = await quietly('digest', () => digests(env, now), 0);
  out.rules = await quietly('rules', () => automationJobs(env, ctx, now), {});
  out.status = await quietly('status', () => statusReminders(env, ctx, now), 0);
  out.push = await quietly('push', () => pushPending(env, now), 0);
  return out;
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

const KIND_LINE = { assigned: 'assigned you', mentioned: 'mentioned you' };

/** Email the action-needed Inbox items that are still unread and due, bundled per person. */
export async function sendPendingEmails(env, now = new Date()) {
  const ts = now.toISOString();
  const { results } = await env.DB.prepare(`SELECT n.*, t.title AS task_title FROM notifications n LEFT JOIN tasks t ON t.id = n.task_id
    WHERE n.action_needed = 1 AND n.emailed_at IS NULL AND n.read_at IS NULL AND n.archived_at IS NULL AND n.email_due_at IS NOT NULL AND n.email_due_at <= ?
    ORDER BY n.recipient, n.updated_at LIMIT 300`).bind(ts).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((r) => r.recipient));
  const names = await namesFor(env, results.flatMap((r) => JSON.parse(r.actors || '[]')).filter(Boolean));
  const byPerson = new Map();
  for (const r of results) {
    const p = prefs.get(r.recipient);
    if (!p.email_action) { await markEmailed(env, [r.id], ts, 'off'); continue; }
    if (inQuietHours(p, now)) continue; // waits until quiet hours end
    if (!byPerson.has(r.recipient)) byPerson.set(r.recipient, []);
    byPerson.get(r.recipient).push(r);
  }
  const messages = [];
  const slack = await slackOn(env);
  for (const [to, rows] of byPerson) {
    const items = rows.map((r) => {
      const who = JSON.parse(r.actors || '[]').filter(Boolean).map((e) => names.get(e)).slice(0, 2).join(' and ') || 'Someone';
      const kinds = JSON.parse(r.kinds || '[]').filter((k) => KIND_LINE[k]).map((k) => KIND_LINE[k]);
      return { label: r.task_title || 'A task', note: `${who} ${kinds.join(' and ') || 'needs you'}`, path: `/t/${r.task_id}` };
    });
    // Slack DM instead of the email, for people who chose it (same items, same timing, same quiet hours).
    if (slack && prefs.get(to).slack_dm) {
      const text = items.length === 1 ? `${items[0].note}: <${appUrl(env, items[0].path)}|${items[0].label}>`
        : `${items.length} tasks need you in Yondr Tasks:\n${items.map((it) => `• <${appUrl(env, it.path)}|${it.label}> (${it.note})`).join('\n')}`;
      if (await quietly('slack dm', () => slackDm(env, to, text), false)) { await markEmailed(env, rows.map((r) => r.id), ts); continue; }
    }
    messages.push({
      to, kind: 'action', ref: rows.map((r) => r.id).join('.').slice(0, 120),
      subject: items.length === 1 ? `${items[0].note}: ${items[0].label}` : `${items.length} tasks need you`,
      title: items.length === 1 ? items[0].label : `${items.length} tasks need you`,
      intro: items.length === 1 ? `${items[0].note}.` : 'You haven’t seen these in Yondr Tasks yet.',
      items: items.length === 1 ? [] : items, path: items.length === 1 ? items[0].path : '/inbox', cta: items.length === 1 ? 'Open the task' : 'Open your Inbox',
      why: 'You get this because it needs you and you hadn’t seen it in the app.',
    });
    await markEmailed(env, rows.map((r) => r.id), ts);
  }
  await notify(env, messages);
  return messages.length;
}
async function markEmailed(env, ids, ts) {
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    await env.DB.prepare(`UPDATE notifications SET emailed_at = ? WHERE id IN (${chunk.map(() => '?').join(',')}) AND emailed_at IS NULL`).bind(ts, ...chunk).run();
  }
}

/** The opt-in daily digest, at each person's chosen hour (in their time zone), once a day. */
export async function digests(env, now = new Date()) {
  const { results } = await env.DB.prepare("SELECT email, data FROM prefs WHERE json_extract(data, '$.digest') = 1 OR json_extract(data, '$.digest') = 'true'").all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((r) => r.email));
  const messages = [];
  for (const { email } of results) {
    const p = prefs.get(email);
    if (!p.digest || hourIn(p.tz, now) !== p.digest_hour) continue;
    const today = todayIn(p.tz, now);
    const r = await env.DB.prepare('INSERT OR IGNORE INTO notify_log (kind, recipient, ref, at) VALUES (?, ?, ?, ?)').bind('digest', email, today, now.toISOString()).run();
    if (!r.meta || r.meta.changes !== 1) continue;
    const [{ results: due }, unread] = await Promise.all([
      env.DB.prepare(`SELECT t.id, t.title, t.due_date FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.assignee_email = ? AND t.completed_at IS NULL
        AND t.trashed_at IS NULL AND p.archived_at IS NULL AND p.trashed_at IS NULL AND t.due_date IS NOT NULL AND t.due_date <= ? ORDER BY t.due_date LIMIT 20`).bind(email, today).all(),
      env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE recipient = ? AND read_at IS NULL AND archived_at IS NULL').bind(email).first(),
    ]);
    if (!due.length && !(unread && unread.n)) continue; // nothing to say: no email
    const overdue = due.filter((t) => t.due_date < today).length;
    messages.push({
      to: email, kind: 'digest', ref: today,
      subject: `Your day: ${due.length - overdue} due today${overdue ? `, ${overdue} overdue` : ''}`,
      title: 'Your day in Yondr Tasks',
      intro: `${due.length - overdue} due today${overdue ? `, ${overdue} overdue` : ''}${unread && unread.n ? `, ${unread.n} unread in your Inbox` : ''}.`,
      items: due.map((t) => ({ label: t.title, note: t.due_date < today ? `Overdue (was due ${dueLabel(t.due_date, today)})` : 'Due today', path: `/t/${t.id}` })),
      path: '/my', cta: 'Open My Tasks', why: 'You turned on the daily digest.',
    });
  }
  await notify(env, messages);
  return messages.length;
}
