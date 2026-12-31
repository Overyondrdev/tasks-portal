// The platform's email rule (handbook 06 "Emails to people: one rule for every portal"; owner, 20 Dec 2026: "I want to
// ensure that people aren't receiving too many emails"). An email has to need the person; everything else stays in
// the Inbox (the bell).
//
//   Asked to act  review_request     a task was given to you in Review: please review / approve it
//                 changes_requested  the Asset Library review asked for changes on your task's asset
//                 assign_request     "Ask their manager": you are asked to assign a task (planning rules, PR #17)
//                 task_request       someone outside your reporting line asks you to take a task (src/asks.js)
//                 date_request       asks for a new due date on a task you do (or that you gave)
//                 ask_counter        the person you asked suggests another date: take it or withdraw
//                 → emailed right away; can't be switched off (Settings shows it locked, with the reason);
//                   reminders after 2 and 5 working days while it is still open, then the item shows as overdue in
//                   the person's Inbox and the person who asked gets one Inbox note. The same ask is never sent twice.
//   Mentioned     mentioned          → emailed 10 minutes later if still unread; 3 or more waiting = one email; on by
//                   default, can be switched off; at most 10 mention emails per person per day (then the bell and the
//                   roundup).
//   Everything else (assigned, comments, due dates, done, unblocked, status reminders, …): the Inbox only, plus the
//                 optional roundup (off by default; daily or weekly at the person's time, Eastern).
//
// Each person's Email settings (src/prefs.js; handbook 06 "Email settings: each person chooses") change the timing:
// asks right away or twice a day (9:00 and 14:00 Eastern, working days, together in one email); mentions right away,
// as an hourly / daily / weekly roundup, or off; everything else off or as a daily / weekly roundup (src/jobs.js). A
// roundup is one email listing everything since the last; never empty; no separate emails for that kind.
//
// Limits for every email: never about your own action (src/inbox.js drops the actor); at most one email per task per
// person per hour for mentions (later ones wait for the hour, or the summary; asks are never held back by it); reminders and summaries only on working days
// 8:00–18:00 America/New_York. Emails are queued in `email_queue` and logged in `email_sent` (src/schema.js), sent by
// notify() (src/notify.js); people who chose Slack DMs get the same message as a DM.
import { notify, appUrl } from './notify.js';
import { notifyTask } from './inbox.js';
import { emailDueAt, inQuietHours, prefsFor, savePrefs } from './prefs.js';
import { namesFor } from './people.js';
import { slackDm, slackOn } from './slack.js';
import { newId, nowIso, quietly, str } from './util.js';

export const ASK_KINDS = ['review_request', 'changes_requested', 'assign_request', 'task_request', 'date_request', 'ask_counter'];
export const MENTION_KINDS = ['mentioned'];
export const ZONE = 'America/New_York';
export const MENTION_DELAY_MS = 10 * 60000;
export const ITEM_GAP_MS = 60 * 60000;
export const MENTION_DAILY_CAP = 10;
export const BUNDLE_AT = 3;
export const REMINDER_WORKING_DAYS = [2, 5];
export const WORK_START = 8;
export const WORK_END = 18;

/** 'ask' | 'mention' | null (bell only) for an Inbox kind. */
export const emailKindOf = (kind) => (ASK_KINDS.includes(kind) ? 'ask' : MENTION_KINDS.includes(kind) ? 'mention' : null);

// What each ask asks for: the subject's verb and the line in the email.
const ASK_TEXT = {
  review_request: { verb: 'Review', line: 'asks you to review it' },
  changes_requested: { verb: 'Changes requested', line: 'Changes were requested in the Asset Library review' },
  assign_request: { verb: 'Assign', line: 'asks you to assign it' },
  task_request: { verb: 'Request', line: 'asks you to take this task' },
  date_request: { verb: 'New date', line: 'asks for a new due date' },
  ask_counter: { verb: 'Date suggested', line: 'suggests another date for your request' },
};
const isPerson = (e) => typeof e === 'string' && e.includes('@');

// ---------------------------------------------------------------- Eastern working time

function eastern(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, weekend: parts.weekday === 'Sat' || parts.weekday === 'Sun' };
}
/** The Eastern date ("YYYY-MM-DD"), for the daily caps. */
export const easternDate = (now = new Date()) => eastern(now).date;
/** Working days, 8:00–18:00 Eastern: when reminders and summaries may go. */
export function isWorkingTime(now = new Date()) {
  const e = eastern(now);
  return !e.weekend && e.hour >= WORK_START && e.hour < WORK_END;
}
/** Working days (Mon–Fri, Eastern) after the day of `fromIso`, up to and including today. */
export function workingDaysSince(fromIso, now = new Date()) {
  const start = eastern(new Date(fromIso)).date;
  const end = eastern(now).date;
  let n = 0;
  for (let d = new Date(`${start}T12:00:00Z`); ;) {
    d = new Date(d.getTime() + 86400000);
    const iso = d.toISOString().slice(0, 10);
    if (iso > end) break;
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
    if (n > 60) break;
  }
  return n;
}

export const ASK_SLOTS = [9, 14];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function easternDay(now) { return DAYS.indexOf(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, weekday: 'short' }).format(now)); }
/** Does `now` (any minute of the hour) fall in a roundup slot? mode: twice (asks) | hourly | daily | weekly. */
export function inSlot(p, mode, now) {
  const e = eastern(now);
  if (mode === 'twice') return !e.weekend && ASK_SLOTS.includes(e.hour);
  if (mode === 'hourly') return !inQuietHours(p, now);
  if (e.hour !== p.roundup_hour) return false;
  if (mode === 'daily') return !(p.roundup_workdays && e.weekend);
  if (mode === 'weekly') return easternDay(now) === p.roundup_day;
  return false;
}
/** The start of the next slot strictly after `now` (top of an hour; Eastern offsets are whole hours). */
export function nextSlot(p, mode, now = new Date()) {
  let t = new Date(Math.floor(now.getTime() / 3600000) * 3600000 + 3600000);
  for (let i = 0; i < 24 * 8; i++, t = new Date(t.getTime() + 3600000)) if (inSlot(p, mode, t)) return t.toISOString();
  return t.toISOString();
}
const isRoundup = (mode) => mode === 'hourly' || mode === 'daily' || mode === 'weekly';

// ---------------------------------------------------------------- one-click unsubscribe (signed links)

// The optional kinds a link may turn off, and the pref each one sets.
export const OPTIONAL = { mentions: { mention_mode: 'off' }, summary: { other_mode: 'off' } };
const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** The signing key: random, made once and kept in the settings table (no extra secret to manage). */
async function linkKey(env) {
  let row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'email_link_key'").first();
  if (!row) {
    const fresh = b64u(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value, updated_by, updated_at) VALUES ('email_link_key', ?, 'system', ?)").bind(fresh, nowIso()).run();
    row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'email_link_key'").first();
  }
  return crypto.subtle.importKey('raw', unb64u(row.value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
/** A token for "turn `kind` off for `email`": payload.signature (HMAC-SHA256). */
export async function unsubscribeToken(env, email, kind) {
  const payload = b64u(enc.encode(JSON.stringify({ e: email, k: kind })));
  const sig = await crypto.subtle.sign('HMAC', await linkKey(env), enc.encode(payload));
  return `${payload}.${b64u(sig)}`;
}
/** { email, kind } for a valid token, else null. */
export async function readUnsubscribeToken(env, token) {
  const m = /^([A-Za-z0-9_-]{8,400})\.([A-Za-z0-9_-]{40,50})$/.exec(String(token || ''));
  if (!m) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await linkKey(env), unb64u(m[2]), enc.encode(m[1]));
    if (!ok) return null;
    const { e, k } = JSON.parse(new TextDecoder().decode(unb64u(m[1])));
    return typeof e === 'string' && OPTIONAL[k] ? { email: e, kind: k } : null;
  } catch { return null; }
}

/**
 * /email/unsubscribe?t=… (no session: mail apps post here). POST with a valid token turns that optional kind off for
 * that person (RFC 8058 one-click); GET only opens the Email settings (behind the sign-in).
 */
export async function unsubscribeRoute(request, env, url) {
  const text = (status, body) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  if (request.method === 'GET' || request.method === 'HEAD') return new Response(null, { status: 302, headers: { location: '/profile#email', 'cache-control': 'no-store' } });
  if (request.method !== 'POST') return text(405, 'Method not allowed');
  const who = await readUnsubscribeToken(env, url.searchParams.get('t'));
  if (!who) return text(400, 'This link is not valid. Open Yondr Tasks → Settings → Email settings.');
  await savePrefs(env, who.email, OPTIONAL[who.kind]);
  return text(200, who.kind === 'mentions' ? 'Mention emails are off. Turn them back on in Yondr Tasks → Settings → Email settings.' : 'Roundup emails about everything else are off. Turn them back on in Yondr Tasks → Settings → Email settings.');
}

/** List-Unsubscribe headers: one click for optional kinds, the settings page for asks (they can't be turned off). */
export async function unsubscribeHeaders(env, to, optionalKind) {
  if (!optionalKind) return { 'List-Unsubscribe': `<${appUrl(env, '/profile#email')}>` };
  const t = await unsubscribeToken(env, to, optionalKind);
  return { 'List-Unsubscribe': `<${appUrl(env, `/email/unsubscribe?t=${t}`)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

// ---------------------------------------------------------------- queueing (called by src/inbox.js)

/**
 * Queue an email for an Inbox event, if the rule says it may be emailed. Asks go out right away (never held by the
 * hourly limit) or at the next twice-a-day slot; mentions 10 minutes later (after the person's quiet hours and the
 * hourly limit), at their next roundup, or not at all (off).
 * { recipient, kind, task, actor, asker, snippet, prefs }
 */
export async function queueEmail(env, ctx, { recipient, kind, task, actor, asker, snippet, prefs }) {
  const ek = emailKindOf(kind);
  if (!ek || !task || !task.id) return null;
  const ts = new Date();
  if (ek === 'ask') {
    // The same ask is never sent twice: one open ask per person, task and kind.
    const open = await env.DB.prepare('SELECT id FROM email_queue WHERE recipient = ? AND task_id = ? AND event = ? AND resolved_at IS NULL AND skipped IS NULL').bind(recipient, task.id, kind).first();
    if (open) return null;
  } else if (prefs && prefs.mention_mode === 'off') return null;
  const p = prefs || {};
  const twice = ek === 'ask' && p.ask_mode === 'twice';
  const due = ek === 'ask' ? (twice ? nextSlot(p, 'twice', ts) : ts.toISOString())
    : isRoundup(p.mention_mode) ? nextSlot(p, p.mention_mode, ts)
    : prefs ? emailDueAt({ ...prefs }, ts) : new Date(ts.getTime() + MENTION_DELAY_MS).toISOString();
  const id = newId();
  await env.DB.prepare(`INSERT INTO email_queue (id, recipient, kind, event, task_id, project_id, actor, asked_by, snippet, created_at, due_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, recipient, ek, kind, task.id, task.project_id || null, actor || null, isPerson(asker) ? asker : isPerson(actor) ? actor : null, str(snippet, 280), ts.toISOString(), due).run();
  if (ek === 'ask' && !twice) {
    const work = quietly('ask email', () => sendPendingEmails(env, ts, { ids: [id] }));
    if (ctx && ctx.waitUntil) ctx.waitUntil(work); else await work;
  }
  return id;
}

/** After a task changed: close the open asks on it that its new state answers (so a later ask is a new one). */
export async function resolveAsks(env, task) {
  const { results } = await env.DB.prepare('SELECT id, recipient, event FROM email_queue WHERE task_id = ? AND kind = ? AND resolved_at IS NULL AND skipped IS NULL').bind(task.id, 'ask').all();
  const done = results.filter((r) => !askOpen(r.event, task, r.recipient)).map((r) => r.id);
  if (done.length) await setQueue(env, done, 'resolved_at = ?', nowIso());
  return done.length;
}

// ---------------------------------------------------------------- sending

/** Is this ask still waiting for the person? (A task's state answers it.) */
export function askOpen(event, task, recipient) {
  if (!task || task.completed_at || task.trashed_at) return false;
  if (event === 'review_request') return task.status === 'review' && task.assignee_email === recipient;
  if (event === 'changes_requested') return task.assignee_email === recipient && task.status !== 'review' && task.status !== 'done';
  if (event === 'assign_request') return !task.assignee_email;
  // Requests (src/asks.js) are closed when they're answered or withdrawn (closeEmails there), not by the task's state.
  if (event === 'task_request' || event === 'date_request' || event === 'ask_counter') return true;
  return false;
}

async function lastEmailFor(env, recipient, taskId) {
  const r = await env.DB.prepare('SELECT MAX(at) AS at FROM email_sent WHERE recipient = ? AND task_id = ?').bind(recipient, taskId).first();
  return r && r.at ? r.at : null;
}
async function mentionEmailsToday(env, recipient, now) {
  const r = await env.DB.prepare("SELECT COUNT(DISTINCT email_id) AS n FROM email_sent WHERE recipient = ? AND kind = 'mention' AND day = ?").bind(recipient, easternDate(now)).first();
  return r ? r.n : 0;
}
async function logSent(env, emailId, recipient, kind, taskIds, now) {
  const at = now.toISOString(); const day = easternDate(now);
  await env.DB.batch(taskIds.map((t) => env.DB.prepare('INSERT INTO email_sent (email_id, recipient, kind, task_id, at, day) VALUES (?, ?, ?, ?, ?, ?)').bind(emailId, recipient, kind, t || '', at, day)));
}
const setQueue = (env, ids, sql, ...args) => (ids.length ? env.DB.prepare(`UPDATE email_queue SET ${sql} WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...args, ...ids).run() : null);

/** Hand one message to Slack (for people who chose DMs) or to notify(). */
async function deliver(env, prefs, message, slack) {
  if (slack && prefs.slack_dm) {
    const text = `${message.title}${message.intro ? `: ${message.intro}` : ''} <${appUrl(env, message.path)}|${message.cta}>`;
    if (await quietly('slack dm', () => slackDm(env, message.to, text), false)) return 1;
  }
  return notify(env, [message]);
}

/**
 * Send what is due in the queue (asks and mentions). `ids` limits it to those rows (an ask, right away).
 * Returns how many emails went out.
 */
export async function sendPendingEmails(env, now = new Date(), { ids = null } = {}) {
  const ts = now.toISOString();
  const { results } = await env.DB.prepare(`SELECT q.*, t.title AS task_title, t.status AS task_status, t.assignee_email AS task_assignee, t.completed_at AS task_done, t.trashed_at AS task_trashed
    FROM email_queue q LEFT JOIN tasks t ON t.id = q.task_id
    WHERE q.sent_at IS NULL AND q.skipped IS NULL AND q.due_at <= ? ${ids ? `AND q.id IN (${ids.map(() => '?').join(',')})` : ''}
    ORDER BY q.recipient, q.created_at LIMIT 300`).bind(ts, ...(ids || [])).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((r) => r.recipient));
  const names = await namesFor(env, results.flatMap((r) => [r.actor, r.asked_by]).filter(isPerson));
  const slack = await slackOn(env);
  const nameOf = (e) => (isPerson(e) ? names.get(e) || e.split('@')[0] : null);
  let sent = 0;
  const byPerson = new Map();
  for (const r of results) {
    if (!byPerson.has(r.recipient)) byPerson.set(r.recipient, { asks: [], mentions: [] });
    byPerson.get(r.recipient)[r.kind === 'ask' ? 'asks' : 'mentions'].push(r);
  }
  for (const [to, { asks, mentions }] of byPerson) {
    const p = prefs.get(to);
    // At most one email per task per person per hour: later mentions wait for the hour. Asks never wait (handbook
    // PR #148): an ask goes right away even if this task was emailed to the person in the last hour.
    const roundup = isRoundup(p.mention_mode); // a roundup lists everything since the last: no hourly limit, no cap
    const ripe = [...asks];
    for (const r of mentions) {
      if (roundup) { ripe.push(r); continue; }
      const last = await lastEmailFor(env, to, r.task_id);
      if (last && Date.parse(last) + ITEM_GAP_MS > now.getTime()) { await setQueue(env, [r.id], 'due_at = ?', new Date(Date.parse(last) + ITEM_GAP_MS).toISOString()); continue; }
      ripe.push(r);
    }
    // Asks: never switched off. Right away: one email each. Twice a day: the slot's asks together in one email.
    const open = [];
    for (const r of ripe.filter((x) => x.kind === 'ask')) {
      const task = { status: r.task_status, assignee_email: r.task_assignee, completed_at: r.task_done, trashed_at: r.task_trashed };
      if (!askOpen(r.event, task, to)) { await setQueue(env, [r.id], 'skipped = ?, resolved_at = ?', 'resolved', ts); continue; }
      const claim = await env.DB.prepare('UPDATE email_queue SET sent_at = ? WHERE id = ? AND sent_at IS NULL').bind(ts, r.id).run();
      if (claim.meta && claim.meta.changes === 1) open.push(r);
    }
    const askEmails = p.ask_mode === 'twice' && open.length > 1 ? [open] : open.map((r) => [r]);
    for (const group of askEmails) {
      const msg = group.length === 1 ? await askMessage(env, group[0], nameOf, false) : await askRoundupMessage(env, to, group, nameOf);
      // Mentions on these tasks still waiting for this person ride along with the ask instead of a second email.
      for (const r of group) {
        const { results: along } = await env.DB.prepare("SELECT id, actor FROM email_queue WHERE recipient = ? AND task_id = ? AND kind = 'mention' AND sent_at IS NULL AND skipped IS NULL").bind(to, r.task_id).all();
        if (!along.length) continue;
        await setQueue(env, along.map((x) => x.id), 'sent_at = ?, skipped = ?', ts, 'with_ask');
        const who = [...new Set(along.map((x) => nameOf(x.actor)).filter(Boolean))].join(' and ') || 'Someone';
        if (group.length === 1) msg.intro += ` ${who} also mentioned you on it.`;
        else { const it = msg.items.find((i) => i.path === `/t/${r.task_id}`); if (it) it.note += ` · ${who} also mentioned you`; }
      }
      await logSent(env, group[0].id, to, 'ask', group.map((r) => r.task_id), now);
      sent += await deliver(env, p, msg, slack);
    }
    // Mentions: still unread (opening the task cancels it), switched on, under the daily cap; 3 or more = one email.
    const waiting = [];
    for (const r of ripe.filter((x) => x.kind === 'mention')) {
      if (p.mention_mode === 'off') { await setQueue(env, [r.id], 'skipped = ?', 'off'); continue; }
      const unread = await env.DB.prepare('SELECT 1 AS y FROM notifications WHERE recipient = ? AND task_id = ? AND read_at IS NULL AND archived_at IS NULL').bind(to, r.task_id).first();
      if (!unread) { await setQueue(env, [r.id], 'skipped = ?', 'read'); continue; }
      waiting.push(r);
    }
    if (!waiting.length) continue;
    // One row per task (two mentions on one task are one item).
    const perTask = new Map();
    for (const r of waiting) { if (!perTask.has(r.task_id)) perTask.set(r.task_id, []); perTask.get(r.task_id).push(r); }
    const groups = [...perTask.values()];
    const emails = roundup || groups.length >= BUNDLE_AT ? [groups] : groups.map((g) => [g]);
    let today = await mentionEmailsToday(env, to, now);
    for (const email of emails) {
      const rowIds = email.flat().map((r) => r.id);
      if (!roundup && today >= MENTION_DAILY_CAP) { await setQueue(env, rowIds, 'skipped = ?', 'capped'); continue; } // the bell and the summary have it
      const claim = await env.DB.prepare(`UPDATE email_queue SET sent_at = ? WHERE id IN (${rowIds.map(() => '?').join(',')}) AND sent_at IS NULL`).bind(ts, ...rowIds).run();
      if (!claim.meta || claim.meta.changes !== rowIds.length) continue;
      const msg = await mentionMessage(env, to, email, nameOf, roundup ? p.mention_mode : null);
      await logSent(env, rowIds[0], to, 'mention', email.map((g) => g[0].task_id), now);
      today++;
      sent += await deliver(env, p, msg, slack);
    }
  }
  return sent;
}

async function askMessage(env, r, nameOf, reminder, n = 0) {
  const t = ASK_TEXT[r.event] || { verb: 'Needs you', line: 'needs you' };
  const who = nameOf(r.asked_by) || nameOf(r.actor);
  const title = r.task_title || 'A task';
  const line = r.event === 'changes_requested' ? t.line : `${who || 'Someone'} ${t.line}`;
  const askedWhen = reminder ? ` ${n === 1 ? 'Asked 2 working days ago.' : 'Asked 5 working days ago. This is the last reminder.'}` : '';
  const reply = isPerson(r.asked_by) ? r.asked_by : isPerson(r.actor) ? r.actor : null;
  return {
    to: r.recipient, kind: reminder ? 'reminder' : 'ask', ref: `${r.id}${reminder ? `-r${n}` : ''}`,
    subject: `${reminder ? 'Reminder: ' : ''}${t.verb}: ${title}`,
    title, intro: `${line}.${r.snippet && r.snippet !== title ? ` “${r.snippet}”` : ''}${askedWhen}`, path: `/t/${r.task_id}`, cta: 'Open the task',
    why: `You’re getting this because ${r.event === 'changes_requested' ? 'a review asked for changes on your task' : `${who || 'someone'} asked you to ${t.verb.toLowerCase()} it`}. Emails that ask you to act can’t be turned off.`,
    replyTo: reply, headers: await unsubscribeHeaders(env, r.recipient, null),
  };
}

async function askRoundupMessage(env, to, rows, nameOf) {
  const items = rows.map((r) => {
    const t = ASK_TEXT[r.event] || { verb: 'Needs you', line: 'needs you' };
    const who = nameOf(r.asked_by) || nameOf(r.actor);
    return { label: `${t.verb}: ${r.task_title || 'A task'}`, note: r.event === 'changes_requested' ? t.line : `${who || 'Someone'} ${t.line}`, path: `/t/${r.task_id}` };
  });
  return {
    to, kind: 'ask', ref: rows[0].id,
    subject: `${rows.length} asks: ${items.slice(0, 2).map((i) => i.label).join(', ')}${rows.length > 2 ? ` and ${rows.length - 2} more` : ''}`,
    title: `${rows.length} tasks are waiting for you`, intro: 'Your asks since the last email (you get them twice a day).', items, path: '/inbox', cta: 'Open your Inbox',
    why: 'You’re getting this because people asked you to act, and you chose to get asks twice a day. Emails that ask you to act can’t be turned off.',
    replyTo: null, headers: await unsubscribeHeaders(env, to, null),
  };
}

async function mentionMessage(env, to, groups, nameOf, roundup = null) {
  const first = groups[0][0];
  const actors = [...new Set(groups.flat().map((r) => r.actor).filter(isPerson))];
  const items = groups.map((g) => ({ label: g[0].task_title || 'A task', note: `${[...new Set(g.map((r) => nameOf(r.actor)).filter(Boolean))].join(' and ') || 'Someone'} mentioned you${g[g.length - 1].snippet ? `: “${str(g[g.length - 1].snippet, 140)}”` : ''}`, path: `/t/${g[0].task_id}` }));
  const one = groups.length === 1 && !roundup;
  const names = items.slice(0, 2).map((i) => i.label).join(', ');
  if (roundup) {
    const word = { hourly: 'Hourly', daily: 'Daily', weekly: 'Weekly' }[roundup];
    return {
      to, kind: 'mention_roundup', ref: first.id,
      subject: `${word} mentions: ${names}${groups.length > 2 ? ` and ${groups.length - 2} more` : ''}`,
      title: `You were mentioned on ${groups.length} task${groups.length === 1 ? '' : 's'}`, intro: 'Since your last roundup, and not yet seen in Yondr Tasks.',
      items, path: groups.length === 1 ? items[0].path : '/inbox', cta: groups.length === 1 ? 'Open the task' : 'Open your Inbox',
      why: `You’re getting this because you chose a ${roundup} roundup for mentions in Email settings.`,
      replyTo: actors.length === 1 ? actors[0] : null, headers: await unsubscribeHeaders(env, to, 'mentions'),
    };
  }
  return {
    to, kind: 'mention', ref: first.id,
    subject: one ? `${nameOf(first.actor) || 'Someone'} mentioned you: ${items[0].label}` : `${groups.length} mentions: ${names}${groups.length > 2 ? ` and ${groups.length - 2} more` : ''}`,
    title: one ? items[0].label : `You were mentioned on ${groups.length} tasks`,
    intro: one ? `${items[0].note}.` : 'You haven’t seen these in Yondr Tasks yet.',
    items: one ? [] : items, path: one ? items[0].path : '/inbox', cta: one ? 'Open the task' : 'Open your Inbox',
    why: `You’re getting this because you were @mentioned and hadn’t seen it in the app after 10 minutes.`,
    replyTo: actors.length === 1 ? actors[0] : null, headers: await unsubscribeHeaders(env, to, 'mentions'),
  };
}

// ---------------------------------------------------------------- reminders for asks

/**
 * Asks still open after 2 working days get a reminder, after 5 a second (and last) one; with the second, the item
 * shows as overdue in the person's Inbox and the person who asked gets one Inbox note. Working days 8:00–18:00
 * Eastern only. Resolved asks are closed here.
 */
export async function askReminders(env, ctx, now = new Date()) {
  if (!isWorkingTime(now)) return 0;
  const since = new Date(now.getTime() - 30 * 86400000).toISOString();
  const { results } = await env.DB.prepare(`SELECT q.*, t.title AS task_title, t.status, t.assignee_email, t.completed_at, t.trashed_at, t.project_id AS t_project
    FROM email_queue q LEFT JOIN tasks t ON t.id = q.task_id
    WHERE q.kind = 'ask' AND q.sent_at IS NOT NULL AND q.resolved_at IS NULL AND q.reminders < 2 AND q.sent_at >= ? LIMIT 300`).bind(since).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((r) => r.recipient));
  const names = await namesFor(env, results.flatMap((r) => [r.actor, r.asked_by]).filter(isPerson));
  const nameOf = (e) => (isPerson(e) ? names.get(e) || e.split('@')[0] : null);
  const slack = await slackOn(env);
  let n = 0;
  for (const r of results) {
    if (!askOpen(r.event, r, r.recipient)) { await setQueue(env, [r.id], 'resolved_at = ?', now.toISOString()); continue; }
    const days = workingDaysSince(r.sent_at, now);
    const next = r.reminders + 1;
    if (days < REMINDER_WORKING_DAYS[r.reminders]) continue;
    // The hourly limit holds for reminders too.
    const last = await lastEmailFor(env, r.recipient, r.task_id);
    if (last && Date.parse(last) + ITEM_GAP_MS > now.getTime()) continue;
    const claim = await env.DB.prepare('UPDATE email_queue SET reminders = ?, reminded_at = ? WHERE id = ? AND reminders = ?').bind(next, now.toISOString(), r.id, r.reminders).run();
    if (!claim.meta || claim.meta.changes !== 1) continue;
    await logSent(env, `${r.id}-r${next}`, r.recipient, 'reminder', [r.task_id], now);
    n += await deliver(env, prefs.get(r.recipient), await askMessage(env, r, nameOf, true, next), slack);
    if (next === 2) {
      await setQueue(env, [r.id], 'overdue_at = ?', now.toISOString());
      const task = { id: r.task_id, project_id: r.t_project || r.project_id };
      const what = (ASK_TEXT[r.event] || { verb: 'act' }).verb.toLowerCase();
      await notifyTask(env, ctx, { task, kind: 'ask_overdue', actor: null, recipients: [r.recipient], snippet: `Still waiting for you to ${what} it (asked 5 working days ago)` });
      if (isPerson(r.asked_by) && r.asked_by !== r.recipient) {
        await notifyTask(env, ctx, { task, kind: 'ask_unanswered', actor: r.recipient, recipients: [r.asked_by], snippet: `${nameOf(r.recipient)} hasn’t answered your ask after two reminders` });
      }
    }
  }
  return n;
}
