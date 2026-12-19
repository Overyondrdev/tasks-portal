// Workspaces, projects, members, sections, templates and the trash.
import { appRoleOf, atLeastLevel, PROJECT_ROLES, projectAccess, visibleProjects, workspaceAccess, WS_ROLES } from './access.js';
import { bad, forbidden, HttpError, notFound } from './http.js';
import { addSection, logActivity, shapeProject } from './tasks.js';
import { BUILT_IN, KINDS, builtIn, spanOf } from './templates.js';
import { addDays, isIsoDate, todayIn } from '../public/js/dates.js';
import { byRank, isRank, rankAfter } from '../public/js/rank.js';
import { cleanRule } from '../public/js/recur.js';
import { audit, cleanEmails, newId, nowIso, parseJson, str } from './util.js';
import { rememberPeople } from './people.js';
import { projectFields, fieldValues } from './fields.js';
import { REGIONS, VERTICALS, cleanFieldDef } from '../public/js/fields.js';

export const COLORS = ['forest', 'moss', 'lichen', 'sky', 'plum', 'clay', 'sun', 'stone'];
const VIEWS = ['board', 'list', 'calendar', 'timeline'];

// ---------------------------------------------------------------- workspaces

export async function myWorkspaces(env, user) {
  const sql = user.app === 'owner' || user.app === 'admin'
    ? `SELECT w.id, w.name, wm.role FROM workspaces w LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.email = ? WHERE w.archived_at IS NULL ORDER BY w.name`
    : `SELECT w.id, w.name, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.email = ? WHERE w.archived_at IS NULL ORDER BY w.name`;
  return (await env.DB.prepare(sql).bind(user.email).all()).results;
}

/** Anyone signed in can start a workspace (they become its owner). */
export async function createWorkspace(env, user, b) {
  const name = str(b.name, 80);
  if (!name) throw bad('Name the workspace.');
  const id = newId();
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO workspaces (id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(id, name, user.email, ts, ts),
    env.DB.prepare("INSERT INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, 'owner', ?, ?)").bind(id, user.email, user.email, ts),
  ]);
  await audit(env.DB, user.email, 'workspace.create', id, { name });
  return { id, name, role: 'owner' };
}

export async function workspaceDetail(env, user, id) {
  const { workspace, role, manage, create } = await workspaceAccess(env, user, id);
  const [projects, members] = await Promise.all([
    visibleProjects(env, user, { workspaceId: id }),
    env.DB.prepare('SELECT wm.email, wm.role, wm.added_at, p.name FROM workspace_members wm LEFT JOIN people p ON p.email = wm.email WHERE wm.workspace_id = ? ORDER BY wm.role, wm.email').bind(id).all(),
  ]);
  const ids = projects.map((p) => p.id);
  const stats = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT project_id, COUNT(*) AS total, SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN completed_at IS NULL AND due_date < ? THEN 1 ELSE 0 END) AS overdue
      FROM tasks WHERE project_id IN (${chunk.map(() => '?').join(',')}) AND trashed_at IS NULL AND parent_id IS NULL GROUP BY project_id`).bind(todayIn('UTC'), ...chunk).all();
    for (const r of results) stats.set(r.project_id, r);
  }
  return {
    workspace: { id: workspace.id, name: workspace.name, created_at: workspace.created_at },
    role, can_manage: manage, can_create: create,
    projects: projects.filter((p) => !p.is_personal).map((p) => ({ ...shapeProject(p, p.level), stats: stats.get(p.id) || { total: 0, done: 0, overdue: 0 } })),
    members: members.results,
  };
}

export async function updateWorkspace(env, user, id, b) {
  const { manage } = await workspaceAccess(env, user, id);
  if (!manage) throw forbidden('Only workspace owners and admins can do that.');
  const name = str(b.name, 80);
  if (!name) throw bad('Name the workspace.');
  await env.DB.prepare('UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?').bind(name, nowIso(), id).run();
  await audit(env.DB, user.email, 'workspace.rename', id, { name });
  return { ok: true };
}

/** Add, change or remove a workspace member. { email, role: owner|admin|member|guest|null, name? } */
export async function setWorkspaceMember(env, user, id, b) {
  const { role: myRole, manage } = await workspaceAccess(env, user, id);
  if (!manage) throw forbidden('Only workspace owners and admins can change members.');
  const email = cleanEmails(b.email, env)[0];
  if (!email) throw bad('Pick a Yondr colleague (an @overyondr.com address).');
  const next = b.role === null || b.role === '' ? null : str(b.role, 20);
  if (next && !WS_ROLES.includes(next)) throw bad('Choose Owner, Admin, Member or Guest.');
  const cur = await env.DB.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND email = ?').bind(id, email).first();
  const current = cur ? cur.role : null;
  // Only owners (of the workspace, or of the app) make or unmake owners. Nobody leaves a workspace without an owner.
  const ownerPower = myRole === 'owner' || user.app === 'owner';
  if ((next === 'owner' || current === 'owner') && !ownerPower) throw forbidden('Only workspace owners can add or change owners.');
  if (current === 'owner' && next !== 'owner') {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'").bind(id).first()).n;
    if (n <= 1) throw new HttpError(409, 'This is the last owner. Make someone else an owner first.');
  }
  if (current === next) return { ok: true, changed: false };
  const ts = nowIso();
  if (next) {
    await env.DB.prepare(`INSERT INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, email) DO UPDATE SET role = excluded.role`).bind(id, email, next, user.email, ts).run();
  } else {
    // A membership is a link, not data: removing it is allowed (scripts/check.mjs). Their tasks stay.
    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND email = ?').bind(id, email).run();
  }
  if (b.name) await rememberPeople(env, [{ email, name: b.name }]);
  await audit(env.DB, user.email, 'workspace.member', id, { email, from: current, to: next });
  return { ok: true, changed: true };
}

// ---------------------------------------------------------------- projects

function cleanDate(v, label) {
  if (v === null || v === '' || v === undefined) return null;
  if (!isIsoDate(v)) throw bad(`${label} must be a date.`);
  return v;
}

/**
 * Create a project, empty or from a template. b = { workspace_id, name, privacy?, color?, template?: built-in id or a
 * template project's id, start_date?, default_view? }.
 */
export async function createProject(env, user, b) {
  const workspaceId = str(b.workspace_id, 40);
  const { create } = await workspaceAccess(env, user, workspaceId);
  if (!create) throw forbidden('Guests can’t create projects. Ask a workspace admin.');
  const name = str(b.name, 120);
  if (!name) throw bad('Name the project.');
  const privacy = b.privacy === 'private' ? 'private' : 'workspace';
  const color = COLORS.includes(b.color) ? b.color : 'forest';
  const tpl = b.template ? await loadTemplate(env, user, str(b.template, 40), workspaceId) : null;
  // Planned forward from a start date, or back from a launch date: the template's last day lands on it.
  let start = cleanDate(b.start_date, 'Start date') || todayIn('UTC');
  if (tpl && b.plan === 'end') {
    const end = cleanDate(b.end_date, 'Launch date');
    if (!end) throw bad('Pick the launch date.');
    start = addDays(end, -spanOf(tpl));
  }
  const id = newId();
  const ts = nowIso();
  // A project from a timed template opens on the Timeline, where the project manager adjusts it.
  const timed = tpl && tpl.sections.some((s) => s.tasks.some((t) => t.s != null));
  const view = VIEWS.includes(b.default_view) ? b.default_view : timed ? 'timeline' : 'board';
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO projects (id, workspace_id, name, description, color, privacy, default_view, board_by, owner_email, start_date, source, source_ref, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, workspaceId, name, str(b.description, 4000) || (tpl ? tpl.about || '' : ''), color, privacy, view, tpl ? tpl.board_by : 'status', user.email, start,
        b.source || null, b.source_ref || null, user.email, ts, ts),
    env.DB.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'admin', ?, ?)").bind(id, user.email, user.email, ts),
  ]);
  if (tpl) await instantiate(env, user, id, tpl, start);
  else await addSection(env, id, 'Tasks', null);
  await audit(env.DB, user.email, 'project.create', id, { name, template: tpl ? tpl.id || 'saved' : null });
  return { id };
}

/** A template as { sections: [{ name, tasks: [{ title, d, ... }] }] }: built in, or a saved template project. */
async function loadTemplate(env, user, id, workspaceId) {
  const b = builtIn(id);
  if (b) return b;
  const { project } = await projectAccess(env, user, id);
  if (!project.is_template || project.workspace_id !== workspaceId) throw bad('That template is not in this workspace.');
  if (project.archived_at || project.trashed_at) throw bad('That template is archived.');
  return { id: project.id, about: project.description, board_by: project.board_by || 'status', kind: project.template_kind || 'other', ...(await structure(env, project)) };
}

/** A project's sections, top-level tasks and checklists, with dates as days from its start date. */
async function structure(env, project) {
  const [secs, tasks, checks, deps] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, rank FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(project.id),
    env.DB.prepare('SELECT * FROM tasks WHERE project_id = ? AND trashed_at IS NULL AND parent_id IS NULL').bind(project.id),
    env.DB.prepare('SELECT k.task_id, k.text, k.rank FROM checklist_items k JOIN tasks t ON t.id = k.task_id WHERE t.project_id = ? AND k.archived_at IS NULL').bind(project.id),
    // Dependencies between the project's own top-level tasks go with it (as `after`, by key).
    env.DB.prepare(`SELECT d.task_id, d.blocked_by FROM task_deps d JOIN tasks a ON a.id = d.task_id JOIN tasks b ON b.id = d.blocked_by
      WHERE a.project_id = ?1 AND b.project_id = ?1 AND a.parent_id IS NULL AND b.parent_id IS NULL AND a.trashed_at IS NULL AND b.trashed_at IS NULL`).bind(project.id),
  ]);
  const keyOfTask = new Map(tasks.results.map((t, i) => [t.id, `t${i}`]));
  const afterOf = (id) => deps.results.filter((d) => d.task_id === id).map((d) => keyOfTask.get(d.blocked_by)).filter(Boolean);
  const start = project.start_date || todayIn('UTC');
  const off = (d) => (d ? Math.round((Date.parse(d) - Date.parse(start)) / 86400000) : null);
  // Custom fields go with the template (by position, as `f0`, `f1`…); date values are kept relative, like due dates.
  const fields = await projectFields(env, project.id);
  const values = await fieldValues(env, tasks.results.map((t) => t.id));
  const keyOf = new Map(fields.map((f, i) => [f.id, `f${i}`]));
  const tplValues = (t) => {
    const v = values.get(t.id) || {};
    const out = {};
    for (const f of fields) if (v[f.id] != null) out[keyOf.get(f.id)] = f.type === 'date' ? { rel: off(v[f.id]) } : v[f.id];
    return out;
  };
  return {
    fields: fields.map((f) => ({ name: f.name, type: f.type, options: f.options })),
    sections: secs.results.sort(byRank).map((s) => ({
      name: s.name,
      tasks: tasks.results.filter((t) => t.section_id === s.id).sort(byRank).map((t) => ({
        k: keyOfTask.get(t.id), after: afterOf(t.id),
        title: t.title, description: t.description, d: off(t.due_date), s: off(t.start_date), priority: t.priority,
        recurrence: parseJson(t.recurrence, null), effort: t.effort == null ? null : t.effort, channel: t.channel || null, p: off(t.publish_date), values: tplValues(t),
        checklist: checks.results.filter((c) => c.task_id === t.id).sort(byRank).map((c) => c.text),
      })),
    })),
  };
}

async function instantiate(env, user, projectId, tpl, start) {
  const ts = nowIso();
  const stmts = [];
  // Fields first (f0, f1… in the template's order), so tasks can carry their values.
  const fieldIds = [];
  let fRank = null;
  for (const f of tpl.fields || []) {
    let def;
    try { def = cleanFieldDef(f); } catch { fieldIds.push(null); continue; }
    fRank = rankAfter(fRank);
    const fid = newId();
    fieldIds.push({ id: fid, type: def.type });
    stmts.push(env.DB.prepare('INSERT INTO custom_fields (id, project_id, name, type, options, rank, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(fid, projectId, def.name, def.type, JSON.stringify(def.options), fRank, user.email, ts));
  }
  let sRank = null;
  const idOfKey = new Map();
  const waits = []; // [task id, [keys it waits for]]
  for (const s of tpl.sections) {
    sRank = rankAfter(sRank);
    const sid = newId();
    stmts.push(env.DB.prepare('INSERT INTO sections (id, project_id, name, rank, created_at) VALUES (?, ?, ?, ?, ?)').bind(sid, projectId, s.name, sRank, ts));
    let tRank = null;
    for (const t of s.tasks) {
      tRank = rankAfter(tRank);
      const tid = newId();
      if (t.k) idOfKey.set(t.k, tid);
      if (Array.isArray(t.after) && t.after.length) waits.push([tid, t.after]);
      const rule = t.recurrence ? cleanRule(t.recurrence) : null;
      stmts.push(env.DB.prepare(`INSERT INTO tasks (id, project_id, section_id, title, description, start_date, due_date, priority, status, rank, recurrence, series_id,
        created_by, created_at, updated_at, updated_by, effort, channel, publish_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(tid, projectId, sid, t.title, t.description || '', t.s != null ? addDays(start, t.s) : null, t.d != null ? addDays(start, t.d) : null,
          t.priority || 'none', tRank, rule ? JSON.stringify(rule) : null, rule ? tid : null, user.email, ts, ts, user.email,
          Number.isInteger(t.effort) ? t.effort : null, t.channel || null, t.p != null ? addDays(start, t.p) : null));
      for (const [key, v] of Object.entries(t.values || {})) {
        const f = fieldIds[Number(key.slice(1))];
        if (!f || v == null) continue;
        const val = f.type === 'date' ? (v && v.rel != null ? addDays(start, v.rel) : null) : v;
        if (val != null) stmts.push(env.DB.prepare('INSERT INTO task_field_values (task_id, field_id, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)').bind(tid, f.id, JSON.stringify(val), user.email, ts));
      }
      let cRank = null;
      for (const text of t.checklist || []) {
        cRank = rankAfter(cRank);
        stmts.push(env.DB.prepare('INSERT INTO checklist_items (id, task_id, text, done, rank, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)').bind(newId(), tid, text, cRank, user.email, ts));
      }
    }
  }
  // "Waits for" links (by key), once every task exists. Unknown keys are skipped.
  for (const [tid, keys] of waits) {
    for (const k of keys) {
      const other = idOfKey.get(k);
      if (other && other !== tid) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO task_deps (task_id, blocked_by, created_by, created_at) VALUES (?, ?, ?, ?)').bind(tid, other, user.email, ts));
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

/**
 * A new template in a workspace (anyone who may create projects there): blank, or a copy of a built-in or saved
 * template to customize. b = { workspace_id, name, kind?, from? }. It opens like a project; its Day 0 is today.
 */
export async function createTemplate(env, user, b) {
  const workspaceId = str(b.workspace_id, 40);
  const { create } = await workspaceAccess(env, user, workspaceId);
  if (!create) throw forbidden('Guests can’t make templates. Ask a workspace admin.');
  const src = b.from ? await loadTemplate(env, user, str(b.from, 40), workspaceId) : null;
  const name = str(b.name, 120) || (src ? `${src.name || 'Template'} (our version)` : '');
  if (!name) throw bad('Name the template.');
  const kind = KINDS.includes(b.kind) ? b.kind : (src && src.kind) || 'other';
  const id = newId();
  const ts = nowIso();
  const start = todayIn('UTC');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO projects (id, workspace_id, name, description, color, privacy, default_view, board_by, start_date, is_template, template_kind, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'forest', 'workspace', 'timeline', ?, ?, 1, ?, ?, ?, ?)`).bind(id, workspaceId, name, str(b.about, 4000) || (src ? src.about || '' : ''), src ? src.board_by || 'section' : 'section', start, kind, user.email, ts, ts),
    env.DB.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'admin', ?, ?)").bind(id, user.email, user.email, ts),
  ]);
  if (src) await instantiate(env, user, id, src, start);
  else for (const n of ['Plan', 'Create', 'Review', 'Launch']) await addSection(env, id, n, null);
  await audit(env.DB, user.email, 'project.template', id, { from: b.from || null, kind });
  return { id, name };
}

/** Change a project: name, description, color, privacy, default view, board columns, dates, owner. */
export async function updateProject(env, user, id, b) {
  const boardOnly = Object.keys(b).every((k) => k === 'board_by' || k === 'default_view');
  const { project } = await projectAccess(env, user, id, boardOnly ? 'edit' : 'manage');
  // My board is not a project: its name, privacy and columns-by-section are fixed (its columns are its sections).
  if (project.is_personal) throw bad('Your board’s settings are fixed. Rename or add columns on the board itself.');
  const set = {};
  if ('name' in b) { const n = str(b.name, 120); if (!n) throw bad('Name the project.'); set.name = n; }
  if ('description' in b) set.description = str(b.description, 4000);
  if ('color' in b) { if (!COLORS.includes(b.color)) throw bad('Pick a colour.'); set.color = b.color; }
  if ('privacy' in b) set.privacy = b.privacy === 'private' ? 'private' : 'workspace';
  if ('default_view' in b) { if (!VIEWS.includes(b.default_view)) throw bad('Pick a view.'); set.default_view = b.default_view; }
  if ('board_by' in b) set.board_by = b.board_by === 'section' ? 'section' : 'status';
  if ('start_date' in b) set.start_date = cleanDate(b.start_date, 'Start date');
  if ('due_date' in b) set.due_date = cleanDate(b.due_date, 'Due date');
  if ('owner' in b) set.owner_email = b.owner ? cleanEmails(b.owner, env)[0] || null : null;
  if ('vertical' in b) { if (b.vertical && !VERTICALS.includes(b.vertical)) throw bad('Pick a vertical.'); set.vertical = b.vertical || null; }
  if ('region' in b) { if (b.region && !REGIONS.includes(b.region)) throw bad('Pick a region.'); set.region = b.region || null; }
  if ('template_kind' in b) { if (!project.is_template) throw bad('Only templates have a kind.'); set.template_kind = KINDS.includes(b.template_kind) ? b.template_kind : 'other'; }
  if ('status_day' in b) {
    const d = b.status_day === '' || b.status_day === null ? null : Number(b.status_day);
    if (d !== null && !(Number.isInteger(d) && d >= 0 && d <= 6)) throw bad('Pick a day of the week.');
    set.status_day = d;
  }
  if (b.owner && b.owner_name) await rememberPeople(env, [{ email: set.owner_email, name: b.owner_name }]);
  const cols = Object.keys(set);
  if (!cols.length) return { ok: true };
  await env.DB.prepare(`UPDATE projects SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).bind(...cols.map((c) => set[c]), nowIso(), id).run();
  if (!boardOnly) await audit(env.DB, user.email, 'project.update', id, set);
  return { ok: true };
}

/** Archive / restore / trash / untrash a project. Nothing is deleted. */
export async function projectState(env, user, id, action) {
  const { project } = await projectAccess(env, user, id, 'manage');
  if (project.is_personal) throw bad('Your own list can’t be archived.');
  const ts = nowIso();
  const sql = {
    archive: ['UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]],
    unarchive: ['UPDATE projects SET archived_at = NULL, updated_at = ? WHERE id = ?', [ts, id]],
    trash: ['UPDATE projects SET trashed_at = ?, trashed_by = ?, updated_at = ? WHERE id = ?', [ts, user.email, ts, id]],
    restore: ['UPDATE projects SET trashed_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ?', [ts, id]],
  }[action];
  if (!sql) throw bad('Unknown action.');
  await env.DB.prepare(sql[0]).bind(...sql[1]).run();
  await audit(env.DB, user.email, `project.${action}`, id, {});
  return { ok: true };
}

/** Save a project as a template in its workspace (a copy: sections, top-level tasks, checklists, relative dates). */
export async function saveAsTemplate(env, user, id, b) {
  const { project } = await projectAccess(env, user, id, 'manage');
  if (project.is_personal) throw bad('Your board is just for you: it can’t become a template.');
  const tplId = newId();
  const ts = nowIso();
  const name = str(b.name, 120) || `${project.name} (template)`;
  const kind = KINDS.includes(b.kind) ? b.kind : 'other';
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO projects (id, workspace_id, name, description, color, privacy, default_view, board_by, start_date, is_template, template_kind, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'workspace', ?, ?, ?, 1, ?, ?, ?, ?)`).bind(tplId, project.workspace_id, name, project.description, project.color, project.default_view, project.board_by || 'status',
      project.start_date || todayIn('UTC'), kind, user.email, ts, ts),
    env.DB.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'admin', ?, ?)").bind(tplId, user.email, user.email, ts),
  ]);
  const tpl = await structure(env, project);
  await instantiate(env, user, tplId, tpl, project.start_date || todayIn('UTC'));
  await audit(env.DB, user.email, 'project.template', tplId, { from: id });
  return { id: tplId, name };
}

/** Built-in templates and the workspace's saved ones. */
export async function templates(env, user, workspaceId) {
  const live = workspaceId ? (await visibleProjects(env, user, { workspaceId, templates: true })).filter((p) => !p.archived_at && !p.trashed_at) : [];
  const saved = [];
  for (const p of live) {
    const st = await structure(env, p);
    saved.push({ id: p.id, name: p.name, about: p.description, kind: p.template_kind || 'other', saved: true, can_edit: atLeastLevel(p.level, 'edit'), can_manage: p.level === 'manage', created_by: p.created_by, ...outline(st) });
  }
  return { templates: [...BUILT_IN.map((t) => ({ id: t.id, name: t.name, about: t.about, kind: t.kind, built_in: true, ...outline(t) })), ...saved] };
}
/** What the New project picker shows of a template: its stages, length and a small timeline of its steps. */
function outline(t) {
  const steps = [];
  for (const s of t.sections) for (const x of s.tasks) if (x.d != null || x.s != null) steps.push({ stage: s.name, title: x.title, s: x.s ?? x.d, d: x.d ?? x.s });
  return { sections: t.sections.map((s) => s.name), tasks: t.sections.reduce((n, s) => n + s.tasks.length, 0), span: spanOf(t), steps: steps.slice(0, 40) };
}

// ---------------------------------------------------------------- project members

/** { email, role: admin|member|viewer|null, name? }. Adding someone who isn't in the workspace makes them a guest. */
export async function setProjectMember(env, user, id, b) {
  const { project } = await projectAccess(env, user, id, 'manage');
  if (project.is_personal) throw bad('Your own list is just for you.');
  const email = cleanEmails(b.email, env)[0];
  if (!email) throw bad('Pick a Yondr colleague (an @overyondr.com address).');
  const next = b.role === null || b.role === '' ? null : str(b.role, 20);
  if (next && !PROJECT_ROLES.includes(next)) throw bad('Choose Admin, Member or Viewer.');
  const ts = nowIso();
  const cur = await env.DB.prepare('SELECT role FROM project_members WHERE project_id = ? AND email = ?').bind(id, email).first();
  if (cur && cur.role === 'admin' && next !== 'admin') {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'admin'").bind(id).first()).n;
    const app = await appRoleOf(env, email);
    if (n <= 1 && app !== 'owner') {
      const wsAdmins = (await env.DB.prepare("SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role IN ('owner', 'admin')").bind(project.workspace_id).first()).n;
      if (!wsAdmins) throw new HttpError(409, 'This is the project’s last admin. Make someone else an admin first.');
    }
  }
  if (next) {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id, email) DO UPDATE SET role = excluded.role`).bind(id, email, next, user.email, ts),
      env.DB.prepare("INSERT OR IGNORE INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, 'guest', ?, ?)").bind(project.workspace_id, email, user.email, ts),
    ]);
  } else {
    await env.DB.prepare('DELETE FROM project_members WHERE project_id = ? AND email = ?').bind(id, email).run();
  }
  if (b.name) await rememberPeople(env, [{ email, name: b.name }]);
  await audit(env.DB, user.email, 'project.member', id, { email, from: cur ? cur.role : null, to: next });
  return { ok: true };
}

// ---------------------------------------------------------------- sections

export async function createSection(env, user, projectId, b) {
  await projectAccess(env, user, projectId, 'edit');
  const name = str(b.name, 80);
  if (!name) throw bad('Name the section.');
  let after = null;
  if (b.after_id) {
    const s = await env.DB.prepare('SELECT rank FROM sections WHERE id = ? AND project_id = ?').bind(str(b.after_id, 40), projectId).first();
    after = s ? s.rank : null;
  }
  const id = await addSection(env, projectId, name, after);
  return env.DB.prepare('SELECT id, name, rank FROM sections WHERE id = ?').bind(id).first();
}

export async function updateSection(env, user, id, b) {
  const s = await env.DB.prepare('SELECT * FROM sections WHERE id = ? AND archived_at IS NULL').bind(id).first();
  if (!s) throw notFound('Section not found.');
  await projectAccess(env, user, s.project_id, 'edit');
  if (b.archive) {
    // Archiving a section moves its open tasks to the first other section, so no task is hidden.
    const { results } = await env.DB.prepare('SELECT id, rank FROM sections WHERE project_id = ? AND archived_at IS NULL AND id != ?').bind(s.project_id, id).all();
    if (!results.length) throw bad('A project needs at least one section.');
    const to = results.sort(byRank)[0];
    const last = await env.DB.prepare('SELECT MAX(rank) AS r FROM tasks WHERE section_id = ?').bind(to.id).first();
    const { results: moving } = await env.DB.prepare('SELECT id, rank FROM tasks WHERE section_id = ? AND parent_id IS NULL').bind(id).all();
    let r = last && last.r ? last.r : null;
    const ts = nowIso();
    const stmts = moving.sort(byRank).map((t) => { r = rankAfter(r); return env.DB.prepare('UPDATE tasks SET section_id = ?, rank = ?, updated_at = ?, updated_by = ? WHERE id = ? OR parent_id = ?').bind(to.id, r, ts, user.email, t.id, t.id); });
    stmts.push(env.DB.prepare('UPDATE sections SET archived_at = ? WHERE id = ?').bind(ts, id));
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    return { ok: true, moved_to: to.id };
  }
  const name = 'name' in b ? str(b.name, 80) : s.name;
  if (!name) throw bad('Name the section.');
  const rank = 'rank' in b ? (isRank(b.rank) ? b.rank : null) : s.rank;
  if (!rank) throw bad('Bad position.');
  await env.DB.prepare('UPDATE sections SET name = ?, rank = ? WHERE id = ?').bind(name, rank, id).run();
  return { ok: true };
}

// ---------------------------------------------------------------- trash

/** What's in a workspace's trash that this person may restore: projects (manage) and tasks (edit). */
export async function trashList(env, user, workspaceId) {
  await workspaceAccess(env, user, workspaceId);
  const projects = await visibleProjects(env, user, { workspaceId, withTrashed: true });
  const trashedProjects = projects.filter((p) => p.trashed_at && atLeastLevel(p.level, 'manage'));
  const editable = projects.filter((p) => !p.trashed_at && atLeastLevel(p.level, 'edit')).map((p) => p.id);
  const tasks = [];
  for (let i = 0; i < editable.length; i += 80) {
    const chunk = editable.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT id, title, project_id, trashed_at, trashed_by FROM tasks WHERE project_id IN (${chunk.map(() => '?').join(',')})
      AND trashed_at IS NOT NULL AND (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM tasks WHERE trashed_at IS NOT NULL)) ORDER BY trashed_at DESC LIMIT 200`).bind(...chunk).all();
    tasks.push(...results);
  }
  const names = new Map(projects.map((p) => [p.id, p.name]));
  return {
    projects: trashedProjects.map((p) => ({ id: p.id, name: p.name, trashed_at: p.trashed_at, trashed_by: p.trashed_by })),
    tasks: tasks.map((t) => ({ ...t, project_name: names.get(t.project_id) || '' })).sort((a, b) => (a.trashed_at < b.trashed_at ? 1 : -1)),
  };
}

export { logActivity };
