// Two views across projects: the team Workload and the Content calendar.
//
// Workload (GET /api/workload?workspace=&project=&vertical=&team=&today=): each person's load for this week and the
// next three, as open tasks due in each week (a count, and effort points; public/js/workload.js has the maths).
//   Managers (workspace owners/admins, app owners/admins) see the whole team, in every project they can see.
//   Members see themselves (all their work) and the people in "their projects": the projects they are a member of,
//   created, or have work in.
// Capacity per person per week (points) is set by managers (PUT /api/workload/capacity); default 10.
//
// Content calendar (GET /api/calendar?workspace=&from=&to=): every task due or going live (publish_date) in the
// range, in every project the person can see (their own list too), with the project's vertical, region and colour,
// so the page can filter by vertical, region, channel and project and colour by project or channel.
import { ownerList, visibleProjects, workspaceAccess } from './access.js';
import { bad, forbidden } from './http.js';
import { hydrate } from './tasks.js';
import { computeLoad } from '../public/js/workload.js';
import { boardRow } from './myboard.js';
import { addDays, isIsoDate, todayIn } from '../public/js/dates.js';
import { audit, cleanEmails, nowIso, parseJson, str } from './util.js';

const capKey = (ws) => `capacity:${ws}`;
export async function capacity(env, ws) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(capKey(ws)).first();
  const c = row ? parseJson(row.value, {}) : {};
  return { default: Number(c.default) || 10, people: c.people && typeof c.people === 'object' ? c.people : {} };
}

const isManager = (user, role) => user.app === 'owner' || user.app === 'admin' || role === 'owner' || role === 'admin';

export async function workload(env, user, q) {
  const wsId = str(q.workspace, 40);
  const { role } = await workspaceAccess(env, user, wsId);
  const today = isIsoDate(q.today) ? q.today : todayIn('UTC');
  const manager = isManager(user, role);
  let projects = (await visibleProjects(env, user, { workspaceId: wsId })).filter((p) => !p.archived_at && !p.is_personal);
  if (q.vertical) projects = projects.filter((p) => p.vertical === q.vertical);
  // My board counts in my own row only (nobody else can see it, so it never reaches anyone else's view).
  const board = q.vertical ? null : await ownBoard(env, user);
  if (board) projects.push(board);
  const allIds = projects.map((p) => p.id);
  const rows = [];
  const until = addDays(today, 7 * 5);
  for (let i = 0; i < allIds.length; i += 80) {
    const chunk = allIds.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT * FROM tasks WHERE project_id IN (${chunk.map(() => '?').join(',')}) AND trashed_at IS NULL
      AND completed_at IS NULL AND assignee_email IS NOT NULL AND (due_date IS NULL OR due_date <= ?) LIMIT 3000`).bind(...chunk, until).all();
    rows.push(...results);
  }
  // A member's own projects: member of, created, or has work in.
  let mine = new Set(allIds);
  if (!manager) {
    const { results } = await env.DB.prepare('SELECT project_id FROM project_members WHERE email = ?').bind(user.email).all();
    mine = new Set([...results.map((r) => r.project_id), ...projects.filter((p) => p.created_by === user.email || p.owner_email === user.email).map((p) => p.id),
      ...rows.filter((t) => t.assignee_email === user.email).map((t) => t.project_id)].filter((id) => allIds.includes(id)));
  }
  let tasks = rows.filter((t) => mine.has(t.project_id) || t.assignee_email === user.email);
  if (q.project) tasks = tasks.filter((t) => t.project_id === q.project);
  const people = new Set(tasks.map((t) => t.assignee_email));
  people.add(user.email);
  if (manager) {
    const { results } = await env.DB.prepare("SELECT email FROM workspace_members WHERE workspace_id = ? AND role != 'guest'").bind(wsId).all();
    for (const r of results) people.add(r.email);
  }
  const emails = [...people];
  const info = new Map();
  for (let i = 0; i < emails.length; i += 80) {
    const chunk = emails.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT email, name, team FROM people WHERE email IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
    for (const r of results) info.set(r.email, r);
  }
  const teams = [...new Set([...info.values()].map((p) => p.team).filter(Boolean))].sort();
  let shown = emails;
  if (q.team) shown = shown.filter((e) => (info.get(e) || {}).team === q.team);
  tasks = tasks.filter((t) => shown.includes(t.assignee_email));
  const cap = await capacity(env, wsId);
  const load = computeLoad(tasks.map((t) => ({ id: t.id, assignee: t.assignee_email, due_date: t.due_date, effort: t.effort, completed_at: null })), { today, people: shown, capacity: cap });
  const listed = new Set(load.rows.flatMap((r) => r.weeks.flatMap((w) => w.tasks)));
  const hyd = await hydrate(env, tasks.filter((t) => listed.has(t.id)));
  const used = new Set(tasks.map((t) => t.project_id));
  // Private projects: who can be given their tasks (members, workspace owners and admins, app owners), so the page
  // only offers people who can actually take a task ("Move to"), instead of an error after the click.
  const priv = projects.filter((p) => p.privacy === 'private' && used.has(p.id));
  const only = {};
  if (priv.length) {
    const [pm, wm] = await env.DB.batch([
      env.DB.prepare(`SELECT project_id, email FROM project_members WHERE project_id IN (${priv.map(() => '?').join(',')})`).bind(...priv.map((p) => p.id)),
      env.DB.prepare("SELECT email FROM workspace_members WHERE workspace_id = ? AND role IN ('owner', 'admin')").bind(wsId),
    ]);
    const always = [...wm.results.map((r) => r.email), ...ownerList(env)];
    for (const p of priv) only[p.id] = [...new Set([...always, ...pm.results.filter((r) => r.project_id === p.id).map((r) => r.email)])];
  }
  load.rows.sort((a, b) => (a.email === user.email ? -1 : b.email === user.email ? 1 : 0) || ((info.get(a.email) || {}).name || a.email).localeCompare((info.get(b.email) || {}).name || b.email));
  return {
    today, weeks: load.weeks, scope: manager ? 'team' : 'mine', can_manage: manager,
    rows: load.rows.map((r) => ({ ...r, name: (info.get(r.email) || {}).name || null, team: (info.get(r.email) || {}).team || null })),
    tasks: hyd.map((t) => ({ id: t.id, title: t.title, project_id: t.project_id, assignee: t.assignee, due_date: t.due_date, effort: t.effort, priority: t.priority, status: t.status, parent_id: t.parent_id })),
    projects: projects.filter((p) => (used.has(p.id) || (q.project && p.id === q.project) || allIds.includes(p.id)) && (!p.is_personal || used.has(p.id)))
      .map((p) => ({ id: p.id, name: p.is_personal ? 'My board' : p.name, color: p.color, vertical: p.vertical || null, level: p.level, ...(p.is_personal ? { is_personal: true, only: [user.email] } : only[p.id] ? { only: only[p.id] } : {}) })),
    teams, capacity: cap,
  };
}

/** Managers set a weekly capacity (points): { points } for the default, or { email, points } for one person. */
export async function setCapacity(env, user, b) {
  const wsId = str(b.workspace, 40);
  const { role } = await workspaceAccess(env, user, wsId);
  if (!isManager(user, role)) throw forbidden('Only workspace owners and admins can set capacity.');
  const n = Number(b.points);
  if (!Number.isInteger(n) || n < 1 || n > 200) throw bad('Capacity is a whole number of points, 1 to 200.');
  const cap = await capacity(env, wsId);
  if (b.email) {
    const e = cleanEmails(b.email, env)[0];
    if (!e) throw bad('Pick a Yondr colleague.');
    cap.people[e] = n;
  } else cap.default = n;
  await env.DB.prepare('INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .bind(capKey(wsId), JSON.stringify(cap), user.email, nowIso()).run();
  await audit(env.DB, user.email, 'workload.capacity', wsId, { email: b.email || null, points: n });
  return { capacity: cap };
}

/** My board as a visible project (level manage: it is mine), or null before it exists. Never anyone else's. */
async function ownBoard(env, user) {
  const b = await boardRow(env, user.email);
  if (!b) return null;
  const p = await env.DB.prepare('SELECT * FROM projects WHERE id = ? AND is_personal = 1 AND created_by = ? AND trashed_at IS NULL').bind(b.project_id, user.email).first();
  return p ? { ...p, level: 'manage' } : null;
}

export async function calendar(env, user, q) {
  const from = isIsoDate(q.from) ? q.from : addDays(todayIn('UTC'), -31);
  const to = isIsoDate(q.to) ? q.to : addDays(from, 62);
  if (to < from || Date.parse(to) - Date.parse(from) > 100 * 86400000) throw bad('Ask for up to 100 days at a time.');
  const projects = (await visibleProjects(env, user, { workspaceId: q.workspace ? str(q.workspace, 40) : null })).filter((p) => !p.archived_at);
  // My board is in no one workspace's view: it shows in my calendar whichever workspace I look at.
  const board = await ownBoard(env, user);
  if (board && !projects.some((p) => p.id === board.id)) projects.push(board);
  const ids = projects.map((p) => p.id);
  const rows = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT * FROM tasks WHERE project_id IN (${chunk.map(() => '?').join(',')}) AND trashed_at IS NULL
      AND ((due_date >= ? AND due_date <= ?) OR (publish_date >= ? AND publish_date <= ?)) LIMIT 1500`).bind(...chunk, from, to, from, to).all();
    rows.push(...results);
  }
  const tasks = await hydrate(env, rows.slice(0, 1500));
  const used = new Set(tasks.map((t) => t.project_id));
  return {
    from, to, tasks,
    projects: projects.filter((p) => used.has(p.id) || !p.is_personal).map((p) => ({ id: p.id, name: p.is_personal ? 'My board' : p.name, color: p.color, vertical: p.vertical || null, region: p.region || null, is_personal: !!p.is_personal, level: p.level })),
  };
}
