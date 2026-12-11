// Names for email addresses. The Yondr directory (auth.overyondrdev.com) is the source of truth for people; the app
// keeps only the names it has seen (from the sign-in, or picked from the directory picker) so it can show "Bea Brand"
// instead of an address. No other personal data.
import { EMAIL_RE, nowIso, quietly } from './util.js';

/** Remember the signed-in person (at most once an hour per isolate). */
const seen = new Map();
export async function touchPerson(env, user) {
  const last = seen.get(user.email) || 0;
  if (Date.now() - last < 3600000) return;
  seen.set(user.email, Date.now());
  await quietly('people', () => env.DB.prepare(`INSERT INTO people (email, name, first_seen, last_seen) VALUES (?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET name = COALESCE(excluded.name, people.name), last_seen = excluded.last_seen`)
    .bind(user.email, user.name || null, nowIso(), nowIso()).run());
}

/** Remember names picked from the directory ([{ email, name }]); never overwrites a name from the sign-in. */
export async function rememberPeople(env, list) {
  const rows = (Array.isArray(list) ? list : []).map((p) => ({ email: String((p && p.email) || '').trim().toLowerCase(), name: String((p && p.name) || '').trim().slice(0, 120),
    team: String((p && p.team) || '').trim().slice(0, 60) || null }))
    .filter((p) => EMAIL_RE.test(p.email) && p.name);
  if (!rows.length) return;
  // The directory's team (when the picker gives one) is kept up to date: it is the workload view's Team filter.
  await quietly('people', () => env.DB.batch(rows.slice(0, 50).map((p) => env.DB.prepare(`INSERT INTO people (email, name, first_seen, team) VALUES (?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET name = COALESCE(people.name, excluded.name), team = COALESCE(excluded.team, people.team)`).bind(p.email, p.name, nowIso(), p.team))));
}

/** "cora.contrib@…" → "Cora Contrib" (when no name is known). */
export function nameFromEmail(email) {
  return String(email || '').split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'Someone';
}

/** Names for a set of emails: Map(email → name). */
export async function namesFor(env, emails) {
  const list = [...new Set(emails.filter(Boolean))];
  const out = new Map(list.map((e) => [e, nameFromEmail(e)]));
  for (let i = 0; i < list.length; i += 80) {
    const chunk = list.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT email, name FROM people WHERE email IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
    for (const r of results) if (r.name) out.set(r.email, r.name);
  }
  return out;
}
