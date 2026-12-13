// The Yondr home's hub (overyondrdev.com, overyondr-website-v1 handbook 02 "Hub API"): what Yondr Tasks tells the Dev
// Portal about one person.
//
//   GET /api/hub/summary[?tz=Area/City]
//     { portal, role, unread, counts, needs_you: [item] (≤ 10), week: [{ date, items: [item] }] (7 days),
//       mine: [item] (≤ 10), pulse: { projects, on_track, at_risk, off_track, overdue } | null }
//   GET /api/hub/search?q=  { results: [{ type, id, title, subtitle, url }] (≤ 8) }
//   item = { id, kind, title, url, stage: 'tasks', label, at, due?, from?, action? }
//
// needs_you: unread Inbox items that need the person to act, then their own tasks that are overdue or due today. `tz`
// is the person's time zone (from their browser, via the hub) so "today" is their today; default UTC. pulse: the
// projects they can see (owners and admins only: app owner/admin, or a workspace owner/admin).
//
// Reachable ONLY through the named entrypoint `Hub` (src/index.js exports it): Cloudflare routes the public hostname to
// the default export, so only a Worker with a service binding { entrypoint: "Hub" } can call it; the public /api/hub/*
// answers 404. The Dev Portal forwards the person's own yondr_session and nothing else, so this answers as that person
// with the app's own rules (visibleProjects, taskAccess). Read only: nothing is marked read.
import { visibleProjects } from './access.js';
import { currentUser, withRole } from './auth.js';
import { unreadCount } from './inbox.js';
import { ensureSchemaSoft } from './schema.js';
import { search } from './tasks.js';
import { addDays, todayIn } from '../public/js/dates.js';

export const HUB_PREFIX = '/api/hub/';
/** The URL without trailing slashes (a loop, not a regex: no slow backtracking on odd input). */
const noSlash = (u) => { let s = String(u); while (s.endsWith('/')) s = s.slice(0, -1); return s; };
const MAX = 10;
const base = (env) => noSlash(env.APP_URL || 'https://tasks.overyondrdev.com');
const taskUrl = (env, id) => `${base(env)}/t/${encodeURIComponent(id)}`;
const KIND_WORDS = { assigned: 'Assigned to you', mention: 'You were mentioned', comment: 'New comment', due: 'Due soon', overdue: 'Overdue', review: 'Waiting for your review', approval: 'Waiting for your approval' };

/** A valid IANA time zone, else UTC. Pure. */
export function zone(tz) {
  const t = String(tz || '').slice(0, 64);
  if (!t) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: t }); return t; } catch { return 'UTC'; }
}

/** "due 5 pm"-style words for a task's due date relative to today. Pure. */
export function dueWords(due, today) {
  if (!due) return '';
  if (due < today) return 'overdue';
  if (due === today) return 'due today';
  if (due === addDays(today, 1)) return 'due tomorrow';
  return 'due ' + new Date(due + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
}

export async function hubSummary(env, user, tz = 'UTC') {
  const today = todayIn(zone(tz));
  const weekEnd = addDays(today, 6);
  const projects = await visibleProjects(env, user);
  const open = projects.filter((p) => !p.archived_at);
  const ok = new Map(open.map((p) => [p.id, p]));
  const { results: ws } = await env.DB.prepare('SELECT role FROM workspace_members WHERE email = ?').bind(user.email).all();
  const wsRoles = ws.map((r) => r.role);
  const role = user.app || (wsRoles.includes('owner') ? 'owner' : wsRoles.includes('admin') ? 'admin' : wsRoles.includes('member') ? 'member' : wsRoles.includes('guest') ? 'guest' : null);

  const [{ results: inbox }, { results: mineRows }] = await env.DB.batch([
    env.DB.prepare(`SELECT n.id, n.task_id, n.project_id, n.last_kind, n.last_actor, n.snippet, n.updated_at, t.title AS task_title, t.due_date, t.trashed_at, t.completed_at, p.name AS project_name
       FROM notifications n LEFT JOIN tasks t ON t.id = n.task_id LEFT JOIN projects p ON p.id = n.project_id
      WHERE n.recipient = ? AND n.archived_at IS NULL AND n.read_at IS NULL AND n.action_needed = 1 ORDER BY n.updated_at DESC LIMIT 20`).bind(user.email),
    env.DB.prepare(`SELECT id, project_id, title, due_date, priority, updated_at FROM tasks WHERE assignee_email = ? AND trashed_at IS NULL AND completed_at IS NULL AND parent_id IS NULL
      ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date, rank LIMIT 300`).bind(user.email),
  ]);
  const mine = mineRows.filter((t) => ok.has(t.project_id));
  const needs = [];
  const seen = new Set();
  for (const n of inbox) {
    if (n.task_id && (n.trashed_at || n.completed_at || !ok.has(n.project_id))) continue; // gone, done, or no longer visible
    if (!n.task_id && n.project_id && !ok.has(n.project_id)) continue;
    const key = n.task_id || `n${n.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    needs.push({ id: key, kind: 'inbox', title: n.task_title || n.snippet || 'An update in Yondr Tasks', url: n.task_id ? taskUrl(env, n.task_id) : `${base(env)}/inbox`, stage: 'tasks',
      label: [n.project_name, KIND_WORDS[n.last_kind] || 'Needs you'].filter(Boolean).join(' · '), action: 'Open', at: n.updated_at, due: n.due_date || null, from: n.last_actor || null });
  }
  for (const t of mine) {
    if (!t.due_date || t.due_date > today || seen.has(t.id)) continue;
    seen.add(t.id);
    needs.push({ id: t.id, kind: 'task_due', title: t.title, url: taskUrl(env, t.id), stage: 'tasks',
      label: [ok.get(t.project_id).is_personal ? 'My board' : ok.get(t.project_id).name, dueWords(t.due_date, today)].join(' · '), action: 'Open', at: t.updated_at, due: t.due_date, late: t.due_date < today });
  }
  const shape = (t) => ({ id: t.id, kind: 'task', title: t.title, url: taskUrl(env, t.id), stage: 'tasks',
    label: [ok.get(t.project_id).is_personal ? 'My board' : ok.get(t.project_id).name, dueWords(t.due_date, today)].filter(Boolean).join(' · '), at: t.updated_at, due: t.due_date || null });
  const week = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(today, i);
    week.push({ date, items: mine.filter((t) => t.due_date === date).slice(0, 5).map(shape) });
  }

  let pulse = null;
  if (role === 'owner' || role === 'admin') {
    const real = open.filter((p) => !p.is_personal);
    const ids = real.map((p) => p.id);
    const out = { projects: real.length, on_track: 0, at_risk: 0, off_track: 0, overdue: 0 };
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      const q = chunk.map(() => '?').join(',');
      const [s, o] = await env.DB.batch([
        env.DB.prepare(`SELECT s.status FROM status_updates s WHERE s.project_id IN (${q}) AND s.trashed_at IS NULL
          AND s.created_at = (SELECT MAX(s2.created_at) FROM status_updates s2 WHERE s2.project_id = s.project_id AND s2.trashed_at IS NULL)`).bind(...chunk),
        env.DB.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE project_id IN (${q}) AND trashed_at IS NULL AND completed_at IS NULL AND due_date < ?`).bind(...chunk, today),
      ]);
      for (const r of s.results) if (r.status in out) out[r.status] += 1;
      out.overdue += (o.results[0] && o.results[0].n) || 0;
    }
    pulse = out;
  }
  return {
    portal: 'tasks', role, unread: await unreadCount(env, user.email), today,
    counts: {
      needs_you: needs.length, open: mine.length, due_today: mine.filter((t) => t.due_date === today).length, overdue: mine.filter((t) => t.due_date && t.due_date < today).length,
      this_week: mine.filter((t) => t.due_date && t.due_date >= today && t.due_date <= weekEnd).length,
    },
    needs_you: needs.slice(0, MAX), week, mine: mine.slice(0, MAX).map(shape), pulse,
  };
}

/** Tasks and projects the person may see that match (the app's own search). ≤ 8, projects first. */
export async function hubSearch(env, user, q) {
  const text = String(q || '').trim().slice(0, 100);
  if (text.length < 2) return { results: [] };
  const r = await search(env, user, text);
  const names = new Map((r.task_projects || []).map((p) => [p.id, p]));
  const out = [];
  for (const p of r.projects) out.push({ type: 'project', id: p.id, title: p.name, url: `${base(env)}/p/${encodeURIComponent(p.id)}/board`, subtitle: `Project${p.archived ? ' · archived' : ''}` });
  for (const t of r.tasks) {
    const p = names.get(t.project_id);
    out.push({ type: 'task', id: t.id, title: t.title, url: taskUrl(env, t.id), subtitle: ['Task', p ? (p.is_personal ? 'My board' : p.name) : null, t.completed_at ? 'done' : null].filter(Boolean).join(' · ') });
  }
  return { results: out.slice(0, 8) };
}

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-content-type-options': 'nosniff', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } });

/** The `Hub` entrypoint: sign-in from the forwarded cookie, GET on two paths only, everything else 404. */
export async function hubFetch(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET' || !['/api/hub/summary', '/api/hub/search'].includes(url.pathname)) return answer({ error: 'Not found.' }, 404);
  try {
    const user = await currentUser(request, env).catch(() => null);
    if (!user) return answer({ error: 'Please sign in with your Yondr Google account.' }, 401);
    await ensureSchemaSoft(env.DB);
    await withRole(env, user);
    if (url.pathname === '/api/hub/summary') return answer(await hubSummary(env, user, url.searchParams.get('tz') || 'UTC'));
    return answer(await hubSearch(env, user, url.searchParams.get('q') || ''));
  } catch (e) {
    console.error('hub failed', url.pathname, e && e.stack);
    return answer({ error: 'Something went wrong.' }, 500);
  }
}

export const Hub = { fetch: (request, env) => hubFetch(request, env) };
