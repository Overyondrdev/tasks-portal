// Who may give work to whom, and who may set someone's dates (owner's decision, 19 Dec 2026):
//   "people can start a project and add the different stages and tasks but not assign other people tasks and/or
//   deadlines unless they are their subordinate. If they need design they can't dictate the schedule or delivery for
//   design tasks unless they are the manager of that process."
// So, in projects (My board has its own, stricter rule: only its owner):
//   - anyone who can edit may create tasks, stages and unassigned tasks, and set the dates of unassigned tasks;
//   - you may assign a task to yourself, or to someone who reports to you (directly or further down the line);
//   - you may change the assignee or the dates of a task only when it is unassigned, yours, or assigned to someone who
//     reports to you;
//   - app owners may do all of it, and so may automations (SYSTEM): what an automation assigns was checked when a
//     project admin set the rule up (src/automations.js setAutomation).
// Anyone else asks the person's manager instead (askManager, an Inbox item to the manager).
//
// Reporting lines: the Yondr directory's manager column (read-only KV DIRECTORY, owned by yondr-auth, when bound)
// with Tasks' own table `reporting_lines` on top (app owners and admins edit it in Settings; staging seeds fictional
// people). A row with an empty manager_email clears the directory's line for that person.
import { bad, forbidden } from './http.js';
import { EMAIL_RE, nowIso } from './util.js';

const KV_DATA = 'directory:v1';
// Per database (a WeakMap, so tests and the staging twin's two databases never share it): { at, map }.
let caches = new WeakMap();
export function forgetReportingLines() { caches = new WeakMap(); }

/** Map of person → manager (lower-case emails). Cached a minute per isolate. */
export async function reportingLines(env) {
  const hit = caches.get(env.DB);
  if (hit && hit.at > Date.now() - 60_000) return hit.map;
  const map = new Map();
  if (env.DIRECTORY && typeof env.DIRECTORY.get === 'function') {
    try {
      const d = await env.DIRECTORY.get(KV_DATA, 'json');
      for (const p of (d && d.people) || []) {
        const e = String(p.email || '').toLowerCase(); const m = String(p.manager || '').toLowerCase();
        if (e && m && e !== m) map.set(e, m);
      }
    } catch { /* the directory is a helper, never a blocker */ }
  }
  const { results } = await env.DB.prepare('SELECT email, manager_email FROM reporting_lines').all();
  for (const r of results) {
    if (r.manager_email) map.set(r.email, r.manager_email); else map.delete(r.email);
  }
  caches.set(env.DB, { at: Date.now(), map });
  return map;
}

/** Managers of `email`, nearest first (stops at loops and after 25 steps). */
export function chainOf(map, email) {
  const out = [];
  let cur = String(email || '').toLowerCase();
  const seen = new Set([cur]);
  for (let i = 0; i < 25; i++) {
    const m = map.get(cur);
    if (!m || seen.has(m)) break;
    out.push(m); seen.add(m); cur = m;
  }
  return out;
}

/** Everyone who reports to `email`, directly or further down. */
export function reportsOf(map, email) {
  const me = String(email || '').toLowerCase();
  const out = [];
  for (const person of map.keys()) if (chainOf(map, person).includes(me)) out.push(person);
  return out.sort();
}

/** May `user` give `target` work or set their dates? (No target: yes.) */
export async function canDirect(env, user, target) {
  const t = String(target || '').toLowerCase();
  if (!t || t === user.email) return true;
  if (user.system || user.app === 'owner') return true;
  return chainOf(await reportingLines(env), t).includes(user.email);
}

/** The error for a refused assignment or date change: says whose manager can do it, with an "Ask" path. */
export async function notYours(env, target, what) {
  const map = await reportingLines(env);
  const manager = map.get(String(target).toLowerCase()) || null;
  const e = forbidden(`${what} Only their manager can do that${manager ? '' : ' (no manager is on record for them yet)'}. Leave it unassigned and ask their manager.`);
  e.code = 'not_your_report';
  e.extra = { code: 'not_your_report', person: target, manager };
  return e;
}

/** Refuse unless `user` may direct `target`. */
export async function mustDirect(env, user, target, what) {
  if (!(await canDirect(env, user, target))) throw await notYours(env, target, what);
}

// ---------------------------------------------------------------- reporting lines (Settings)

const clean = (e) => { const v = String(e || '').trim().toLowerCase(); return EMAIL_RE.test(v) ? v : null; };

/** Every line (directory + Tasks' own), for Settings. App owners and admins only. */
export async function listReportingLines(env, user) {
  if (user.app !== 'owner' && user.app !== 'admin') throw forbidden('Only app owners and admins manage reporting lines.');
  const map = await reportingLines(env);
  const { results } = await env.DB.prepare('SELECT email, manager_email, source, updated_by, updated_at FROM reporting_lines').all();
  const own = new Map(results.map((r) => [r.email, r]));
  const lines = [...map.entries()].map(([email, manager]) => ({ email, manager, source: own.has(email) ? own.get(email).source : 'directory' }));
  return { lines: lines.sort((a, b) => a.email.localeCompare(b.email)), directory: !!env.DIRECTORY };
}

/** Set (or clear, with manager null) who someone reports to. App owners and admins only. No loops. */
export async function setReportingLine(env, user, b) {
  if (user.app !== 'owner' && user.app !== 'admin') throw forbidden('Only app owners and admins manage reporting lines.');
  const email = clean(b.email);
  if (!email) throw bad('Pick a person.');
  const manager = b.manager ? clean(b.manager) : null;
  if (b.manager && !manager) throw bad('Pick their manager.');
  if (manager === email) throw bad('Nobody reports to themselves.');
  if (manager && chainOf(await reportingLines(env), manager).includes(email)) throw bad(`That would make a loop: ${manager} already reports to ${email}.`);
  await env.DB.prepare(`INSERT INTO reporting_lines (email, manager_email, source, updated_by, updated_at) VALUES (?, ?, 'manual', ?, ?)
    ON CONFLICT(email) DO UPDATE SET manager_email = excluded.manager_email, source = 'manual', updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(email, manager, user.email, nowIso()).run();
  forgetReportingLines();
  return { email, manager };
}
