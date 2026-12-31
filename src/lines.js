// Reporting lines (owner, 31 Dec 2026): "individuals can't be mandating work for people that aren't under them". Who
// is under whom comes from Marketing Requests (its GET /api/team, asked as the signed-in person over the REQUESTS
// service binding), the same source as the Who's who page: the people directory, with managers a portal admin
// approved. Kept in `people_lines` so a rule still works when Requests can't answer; with no line at all the safe thing
// happens (it's a request, not an assignment).
import { nowIso, quietly } from './util.js';
import { TEST_LINES } from './test-people.js';

const FRESH_MS = 10 * 60_000;
let memo = null; // { at, map } per isolate

/** The session cookies to forward (the person's own; staging's test session too). */
function cookieOf(env, user) {
  const raw = (user && user.cookie) || '';
  const names = ['yondr_session', ...(env.STAGING === '1' ? ['yondr_test_session'] : [])];
  return String(raw).split(/;\s*/).filter((c) => names.includes(c.split('=')[0].trim())).join('; ');
}

async function fetchTeam(env, user) {
  const binding = env.REQUESTS;
  const cookie = cookieOf(env, user);
  if (!binding || typeof binding.fetch !== 'function' || !cookie) return null;
  const res = await binding.fetch(new Request('https://requests.overyondrdev.com/api/team', {
    headers: { cookie, accept: 'application/json', 'user-agent': 'yondr-tasks' }, signal: AbortSignal.timeout(3000),
  }));
  if (!res.ok) return null;
  const b = await res.json().catch(() => null);
  return b && Array.isArray(b.people) ? b.people : null;
}

async function store(env, people) {
  const ts = nowIso();
  const rows = people.filter((p) => p && typeof p.email === 'string' && p.email.endsWith('@overyondr.com')).slice(0, 2000);
  for (let i = 0; i < rows.length; i += 50) {
    await env.DB.batch(rows.slice(i, i + 50).map((p) => env.DB.prepare(`INSERT INTO people_lines (email, name, manager, department, marketing, refreshed_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, manager = excluded.manager, department = excluded.department,
      marketing = excluded.marketing, refreshed_at = excluded.refreshed_at`)
      .bind(p.email.toLowerCase(), String(p.name || '').slice(0, 120) || null, p.manager ? String(p.manager).toLowerCase() : null,
        String(p.department || '').slice(0, 80) || null, String(p.marketing || '').slice(0, 80) || null, ts)));
  }
}

/** Everyone's line: Map email -> { manager, department, marketing, name }. Refreshed from Requests at most every 10 minutes. */
export async function lines(env, user = null) {
  if (memo && Date.now() - memo.at < FRESH_MS) return memo.map;
  const row = await env.DB.prepare('SELECT MAX(refreshed_at) AS at FROM people_lines').first().catch(() => null);
  const stale = !row || !row.at || Date.now() - Date.parse(row.at) > FRESH_MS;
  if (stale && user) {
    const people = await quietly('reporting lines', () => fetchTeam(env, user), null);
    if (people && people.length) await quietly('store lines', () => store(env, people));
  }
  const { results } = await env.DB.prepare('SELECT email, name, manager, department, marketing FROM people_lines').all();
  const map = new Map(results.map((r) => [r.email, r]));
  // Staging (and the local twin): the fictional people's own lines (src/test-people.js). Never in production.
  if (env.STAGING === '1') for (const p of TEST_LINES) map.set(p.email, p);
  memo = { at: Date.now(), map };
  return map;
}
/** Tests and staging resets: forget the per-isolate copy. */
export function forgetLines() { memo = null; }

/** Everyone above a person, nearest first (their manager, their manager's manager, …). */
export function chainAbove(map, email) {
  const out = [];
  const seen = new Set([email]);
  let m = map.get(email)?.manager;
  while (m && !seen.has(m)) {
    out.push(m);
    seen.add(m);
    m = map.get(m)?.manager;
  }
  return out;
}

/** Pure: may `actor` give `target` work and dates? Only someone above them in their reporting line (skip levels too). */
export const canDirect = (map, actor, target) => !!actor && !!target && actor !== target && chainAbove(map, target).includes(actor);

/** Everyone under a person (direct and indirect reports). */
export function under(map, email) {
  const out = [];
  for (const [e] of map) if (e !== email && chainAbove(map, e).includes(email)) out.push(e);
  return out;
}

/** Pure: is this person in marketing (the Marketing department, or on a marketing team in People & routing)? */
export const inMarketing = (map, email) => {
  const p = map.get(email);
  return !!p && (!!p.marketing || /^marketing$/i.test(p.department || ''));
};
