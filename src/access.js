// Who may do what. Enforced here, in the Worker; the app only hides what you can't do.
//
// Three layers (docs/SPEC.md "Roles"):
//   App role (table roles + the OWNER_EMAILS secret; also managed from Yondr Ops):
//     owner  everything in every workspace, app settings and app roles
//     admin  creates workspaces and manages any workspace's members
//   Workspace role (workspace_members): owner | admin | member | guest
//     owner/admin  manage the workspace and its members; open every project in it (private ones too)
//     member       sees every non-private project, edits its tasks, creates projects
//     guest        sees only the projects they are added to
//   Project role (project_members): admin | member | viewer   (adds to what the workspace role gives)
//
// A project level is one of none < view < edit < manage:
//   view    read, comment, react, follow
//   edit    + create, change, move, complete and trash tasks, sections and checklists
//   manage  + project settings, members, archive and trash the project, save it as a template
// A personal project (behind My Tasks quick add) is its owner's alone.
import { HttpError, forbidden, notFound } from './http.js';
import { retry } from './util.js';

export const LEVELS = ['none', 'view', 'edit', 'manage'];
const RANK = { none: 0, view: 1, edit: 2, manage: 3 };
export const atLeastLevel = (have, need) => RANK[have] >= RANK[need];
const max = (a, b) => (RANK[a] >= RANK[b] ? a : b);

export const APP_ROLES = ['owner', 'admin'];
export const WS_ROLES = ['owner', 'admin', 'member', 'guest'];
export const PROJECT_ROLES = ['admin', 'member', 'viewer'];

export function ownerList(env) {
  return String(env.OWNER_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

/** The app role: 'owner' | 'admin' | null. */
export async function appRoleOf(env, email) {
  if (!email) return null;
  if (ownerList(env).includes(email)) return 'owner';
  const row = await retry(() => env.DB.prepare('SELECT role FROM roles WHERE email = ?').bind(email).first(), { label: 'role' });
  return row && APP_ROLES.includes(row.role) ? row.role : null;
}

/** Pure: the level someone has on a project. */
export function projectLevel({ app = null, ws = null, privacy = 'workspace', pm = null, personal = false, removed = false }) {
  if (personal) return pm === 'admin' ? 'manage' : 'none';
  // An open workflow's owner removed this person: out, unless an app owner (src/workflows.js).
  if (removed && !pm && app !== 'owner') return 'none';
  let lvl = 'none';
  if (app === 'owner') lvl = 'manage';
  if (ws === 'owner' || ws === 'admin') lvl = max(lvl, 'manage');
  // Open workflows (a card from My board): every workspace member can see one and join it; members change it.
  else if (ws === 'member' && privacy === 'open') lvl = max(lvl, 'view');
  else if (ws === 'member' && privacy !== 'private') lvl = max(lvl, 'edit');
  if (pm === 'admin') lvl = max(lvl, 'manage');
  else if (pm === 'member') lvl = max(lvl, 'edit');
  else if (pm === 'viewer') lvl = max(lvl, 'view');
  return lvl;
}

/** Pure: may this person manage the workspace's members and settings? */
export const canManageWorkspace = (app, ws) => app === 'owner' || app === 'admin' || ws === 'owner' || ws === 'admin';
/** Pure: may this person create projects in the workspace? */
export const canCreateProject = (app, ws) => app === 'owner' || ws === 'owner' || ws === 'admin' || ws === 'member';

/** The workspace and the person's role in it (null if they have none). Throws 404 when they may not see it. */
export async function workspaceAccess(env, user, workspaceId) {
  const [ws, mem] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM workspaces WHERE id = ?').bind(workspaceId),
    env.DB.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND email = ?').bind(workspaceId, user.email),
  ]);
  const w = ws.results[0];
  const role = mem.results[0] ? mem.results[0].role : null;
  if (!w || (w.archived_at && user.app !== 'owner')) throw notFound('Workspace not found.');
  if (!role && user.app !== 'owner' && user.app !== 'admin') throw notFound('Workspace not found.');
  return { workspace: w, role, manage: canManageWorkspace(user.app, role), create: canCreateProject(user.app, role) };
}

/** A project and the person's level on it. Throws 404 when they can't see it (never 403: no hint that it exists). */
export async function projectAccess(env, user, projectId, need = 'view') {
  const [p, ws, pm, rm] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId),
    env.DB.prepare('SELECT wm.role FROM projects p JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.email = ? WHERE p.id = ?').bind(user.email, projectId),
    env.DB.prepare('SELECT role FROM project_members WHERE project_id = ? AND email = ?').bind(projectId, user.email),
    env.DB.prepare('SELECT 1 AS r FROM project_removed WHERE project_id = ? AND email = ?').bind(projectId, user.email),
  ]);
  const project = p.results[0];
  if (!project) throw notFound('Project not found.');
  const level = projectLevel({ app: user.app, ws: ws.results[0] ? ws.results[0].role : null, privacy: project.privacy, pm: pm.results[0] ? pm.results[0].role : null, personal: !!project.is_personal, removed: !!rm.results[0] });
  if (level === 'none') throw notFound('Project not found.');
  if (project.trashed_at && !atLeastLevel(level, 'manage')) throw notFound('Project not found.');
  if (!atLeastLevel(level, need)) throw forbidden(need === 'edit' ? 'You can view this project but not change it.' : 'Only project admins can do that.');
  return { project, level };
}

/** A task (not its trash state) and the person's level on its project. */
export async function taskAccess(env, user, taskId, need = 'view') {
  const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(taskId).first();
  if (!task) throw notFound('Task not found.');
  try {
    const { project, level } = await projectAccess(env, user, task.project_id, need);
    if (task.trashed_at && !atLeastLevel(level, 'edit')) throw notFound('Task not found.');
    return { task, project, level };
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw notFound('Task not found.');
    throw e;
  }
}

/**
 * Every project this person can see, with their level: [{ ...project, level }]. One query; the level rule above is
 * applied here. Trashed projects are left out (unless `withTrashed`).
 */
export async function visibleProjects(env, user, { workspaceId = null, withTrashed = false, templates = false } = {}) {
  const where = [templates ? 'p.is_template = 1' : 'p.is_template = 0'];
  const args = [user.email, user.email, user.email];
  if (!withTrashed) where.push('p.trashed_at IS NULL');
  if (workspaceId) { where.push('p.workspace_id = ?'); args.push(workspaceId); }
  if (user.app !== 'owner') where.push('(wm.role IS NOT NULL OR pm.role IS NOT NULL)');
  const { results } = await env.DB.prepare(`SELECT p.*, wm.role AS ws_role, pm.role AS pm_role, pr.email AS removed_email FROM projects p
    LEFT JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.email = ?
    LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.email = ?
    LEFT JOIN project_removed pr ON pr.project_id = p.id AND pr.email = ?
    WHERE ${where.join(' AND ')} ORDER BY p.name COLLATE NOCASE`).bind(...args).all();
  return results.map((r) => {
    const level = projectLevel({ app: user.app, ws: r.ws_role, privacy: r.privacy, pm: r.pm_role, personal: !!r.is_personal, removed: !!r.removed_email });
    const { ws_role: _w, pm_role: _p, removed_email: _r, ...p } = r;
    return { ...p, level };
  }).filter((p) => p.level !== 'none');
}
