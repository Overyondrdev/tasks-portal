// Private calendar feeds (iCal), the no-admin way to see your tasks in Google Calendar, Outlook or Apple Calendar:
//   GET /cal/<secret>.ics   your open tasks with a due date or a go-live date, as all-day events (no sign-in: calendar
//                           apps can't sign in; the long random secret is the key). Off until an app owner turns
//                           "Calendar feeds" on (src/appsettings.js).
// Only the SHA-256 of each secret is stored; the link is shown once when made. Making a new one revokes the old; the
// person can also just turn it off. The feed holds only that person's own tasks in projects they can still see, read
// fresh on every fetch, and never anything else. Google Calendar refreshes subscribed feeds every few hours.
import { appRoleOf, visibleProjects } from './access.js';
import { appSettings } from './appsettings.js';
import { bad } from './http.js';
import { appUrl } from './notify.js';
import { addDays, todayIn } from '../public/js/dates.js';
import { nowIso, sha256Hex } from './util.js';
import { CHANNEL_LABEL } from '../public/js/fields.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;

function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function feedStatus(env, user) {
  const s = await appSettings(env);
  const row = await env.DB.prepare('SELECT created_at, last_used_at FROM cal_feeds WHERE email = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1').bind(user.email).first();
  return { enabled: s.ical_enabled, active: !!row, created_at: row ? row.created_at : null, last_used_at: row ? row.last_used_at : null };
}

/** A new private link (the old one stops working). The link is only ever shown in this answer. */
export async function newFeed(env, user) {
  if (!(await appSettings(env)).ical_enabled) throw bad('Calendar feeds are off. An app owner can turn them on in Settings.');
  const ts = nowIso();
  await env.DB.prepare('UPDATE cal_feeds SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').bind(ts, user.email).run();
  const token = newToken();
  await env.DB.prepare('INSERT INTO cal_feeds (hash, email, created_at) VALUES (?, ?, ?)').bind(await sha256Hex(token), user.email, ts).run();
  return { url: appUrl(env, `/cal/${token}.ics`), created_at: ts };
}

export async function revokeFeed(env, user) {
  await env.DB.prepare('UPDATE cal_feeds SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').bind(nowIso(), user.email).run();
  return { ok: true };
}

/** RFC 5545 text: escape \ ; , and newlines. */
export const icsText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Lines longer than 75 octets are folded (CRLF + space). */
export function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch;
    len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const ymd = (iso) => iso.replace(/-/g, '');

/** Pure: the calendar for a list of { id, title, due_date, publish_date, channel, project } (exported for tests). */
export function buildIcs(env, tasks, stamp = new Date()) {
  const dt = stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Yondr//Yondr Tasks//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Yondr Tasks', 'X-PUBLISHED-TTL:PT1H', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H'];
  const event = (uid, date, summary, t) => {
    lines.push('BEGIN:VEVENT', `UID:${uid}@tasks.overyondrdev.com`, `DTSTAMP:${dt}`, `DTSTART;VALUE=DATE:${ymd(date)}`, `DTEND;VALUE=DATE:${ymd(addDays(date, 1))}`,
      `SUMMARY:${icsText(summary)}`, `DESCRIPTION:${icsText(`${t.project}\n${appUrl(env, `/t/${t.id}`)}`)}`, `URL:${appUrl(env, `/t/${t.id}`)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  };
  for (const t of tasks) {
    if (t.due_date) event(`${t.id}-due`, t.due_date, t.title, t);
    if (t.publish_date) event(`${t.id}-live`, t.publish_date, `Goes live${t.channel ? ` (${CHANNEL_LABEL[t.channel] || t.channel})` : ''}: ${t.title}`, t);
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** GET /cal/<secret>.ics */
export async function serveFeed(env, token) {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
  if (!TOKEN_RE.test(token) || !(await appSettings(env)).ical_enabled) return notFound();
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare('SELECT email FROM cal_feeds WHERE hash = ? AND revoked_at IS NULL').bind(hash).first();
  if (!row) return notFound();
  await env.DB.prepare('UPDATE cal_feeds SET last_used_at = ? WHERE hash = ?').bind(nowIso(), hash).run();
  const user = { email: row.email, app: await appRoleOf(env, row.email) };
  const projects = new Map((await visibleProjects(env, user)).filter((p) => !p.archived_at).map((p) => [p.id, p]));
  const today = todayIn('UTC');
  const { results } = await env.DB.prepare(`SELECT id, title, due_date, publish_date, channel, project_id FROM tasks
    WHERE assignee_email = ? AND trashed_at IS NULL AND completed_at IS NULL
    AND ((due_date >= ? AND due_date <= ?) OR (publish_date >= ? AND publish_date <= ?)) LIMIT 1000`)
    .bind(row.email, addDays(today, -60), addDays(today, 400), addDays(today, -60), addDays(today, 400)).all();
  const tasks = results.filter((t) => projects.has(t.project_id)).map((t) => {
    const p = projects.get(t.project_id);
    return { ...t, project: p.is_personal ? 'My own tasks' : p.name };
  });
  return new Response(buildIcs(env, tasks), {
    headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=900', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' },
  });
}
