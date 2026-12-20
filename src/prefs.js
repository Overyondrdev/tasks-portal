// Per-person alert settings. Calm by default: everything lands in the in-app Inbox. Email follows the platform's email
// rule (src/emailrule.js): asks to act always (locked), @mentions on by default (can be switched off; they wait for
// quiet hours), everything else only in the optional daily summary (off by default, at an hour 8:00–18:00 Eastern).
// Browser and desktop notifications are opt-in.
import { bad } from './http.js';
import { hourIn } from '../public/js/dates.js';
import { nowIso, parseJson } from './util.js';

export const KINDS = ['assigned', 'mentioned', 'comment', 'due_soon', 'overdue', 'unblocked', 'completed', 'status_due', 'request_delivered',
  'review_request', 'changes_requested', 'ask_overdue', 'ask_unanswered'];
/** Kinds that need the person ("needs you" in the Inbox, desktop notifications, the home page). Which of them are
 * emailed is the email rule's call (src/emailrule.js ASK_KINDS / MENTION_KINDS), not this list's. */
export const ACTION_KINDS = ['assigned', 'mentioned', 'review_request', 'changes_requested', 'ask_overdue'];
/** The daily summary's hours (Eastern): working hours only. */
export const SUMMARY_HOURS = Array.from({ length: 11 }, (_, i) => 8 + i); // 8:00 … 18:00

export const DEFAULTS = {
  email_asks: true,         // emails that ask me to act: always on (locked; not stored)
  email_mentions: true,     // email @mentions I haven't seen in the app after 10 minutes
  digest: false,            // the daily summary: what's new in my Inbox, due today and overdue (never empty)
  digest_hour: 9,           // its hour, Eastern time, 8–18 (sent on working days only)
  quiet: true,              // quiet hours on
  quiet_start: 19,          // 7 pm
  quiet_end: 8,             // 8 am
  tz: 'America/Los_Angeles',
  browser: false,           // browser notifications (also needs the browser's permission)
  push: false,              // desktop notifications when the app is closed (Web Push; src/push.js)
  slack_dm: false,          // "needs you" alerts as a Slack DM instead of an email (once Slack is connected)
  off: [],                  // kinds I don't want in my Inbox at all (never 'assigned' or 'mentioned')
  board_in_my_tasks: true,  // My Tasks also lists my board's tasks (tagged "My board")
};

export function cleanPrefs(input, base = DEFAULTS) {
  const p = { ...base };
  if (!input || typeof input !== 'object') return p;
  for (const k of ['email_mentions', 'digest', 'quiet', 'browser', 'push', 'slack_dm', 'board_in_my_tasks']) if (k in input) p[k] = !!input[k];
  // Before the email rule, one switch ("email me when something needs me") covered mentions too.
  if (!('email_mentions' in input) && input.email_action === false) p.email_mentions = false;
  p.email_asks = true;
  if ('digest_hour' in input) {
    const n = Number(input.digest_hour);
    if (!Number.isInteger(n) || n < 0 || n > 23) throw bad('Hours are 0 to 23.');
    p.digest_hour = Math.min(18, Math.max(8, n)); // working hours, Eastern
  }
  for (const k of ['quiet_start', 'quiet_end']) {
    if (k in input) {
      const n = Number(input[k]);
      if (!Number.isInteger(n) || n < 0 || n > 23) throw bad('Hours are 0 to 23.');
      p[k] = n;
    }
  }
  if ('tz' in input) {
    const tz = String(input.tz || '');
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); p.tz = tz; } catch { throw bad('Unknown time zone.'); }
  }
  if ('off' in input) p.off = (Array.isArray(input.off) ? input.off : []).filter((k) => KINDS.includes(k) && !ACTION_KINDS.includes(k));
  return p;
}

export async function getPrefs(env, email) {
  const row = await env.DB.prepare('SELECT data FROM prefs WHERE email = ?').bind(email).first();
  return row ? cleanPrefs(parseJson(row.data, {}), DEFAULTS) : { ...DEFAULTS, unset: true };
}
export async function prefsFor(env, emails) {
  const out = new Map();
  const list = [...new Set(emails)];
  for (let i = 0; i < list.length; i += 80) {
    const chunk = list.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT email, data FROM prefs WHERE email IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
    for (const r of results) out.set(r.email, cleanPrefs(parseJson(r.data, {}), DEFAULTS));
  }
  for (const e of list) if (!out.has(e)) out.set(e, { ...DEFAULTS });
  return out;
}

export async function savePrefs(env, email, input) {
  const current = await getPrefs(env, email);
  const { unset: _u, ...base } = current;
  const next = cleanPrefs(input, base);
  delete next.email_action;
  await env.DB.prepare('INSERT INTO prefs (email, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .bind(email, JSON.stringify(next), nowIso()).run();
  return next;
}

/** Is it quiet hours for this person right now? */
export function inQuietHours(p, now = new Date()) {
  if (!p.quiet || p.quiet_start === p.quiet_end) return false;
  const h = hourIn(p.tz, now);
  return p.quiet_start < p.quiet_end ? h >= p.quiet_start && h < p.quiet_end : h >= p.quiet_start || h < p.quiet_end;
}

/** When an action-needed email may go: 10 minutes from now, or when quiet hours end. */
export function emailDueAt(p, now = new Date()) {
  let t = new Date(now.getTime() + 10 * 60000);
  // Step forward an hour at a time (at most a day) until we're out of quiet hours.
  for (let i = 0; i < 25 && inQuietHours(p, t); i++) t = new Date(Math.ceil((t.getTime() + 1) / 3600000) * 3600000);
  return t.toISOString();
}
