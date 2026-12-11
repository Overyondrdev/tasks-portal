// Custom fields per project (text, number, date, pick one, pick several, person). Project admins define them (manage);
// anyone who can edit tasks sets their values (PATCH /api/tasks/:id { fields: { <field id>: value } }). The rules for
// values are shared with the page (public/js/fields.js). Fields are archived, never deleted; a cleared value is stored
// as NULL (the row stays). Templates keep a project's fields (src/projects.js structure/instantiate).
import { projectAccess } from './access.js';
import { bad, notFound } from './http.js';
import { cleanFieldDef, cleanFieldValue, MAX_FIELDS } from '../public/js/fields.js';
import { byRank, isRank, rankAfter } from '../public/js/rank.js';
import { newId, nowIso, parseJson } from './util.js';

export const shapeField = (f) => ({ id: f.id, project_id: f.project_id, name: f.name, type: f.type, options: parseJson(f.options, []), rank: f.rank });

/** A project's active fields, in order. */
export async function projectFields(env, projectId) {
  const { results } = await env.DB.prepare('SELECT * FROM custom_fields WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
  return results.map(shapeField).sort(byRank);
}

/** Values for a set of tasks: Map(task id → { field id: value }). Cleared values are left out. */
export async function fieldValues(env, taskIds) {
  const out = new Map();
  for (let i = 0; i < taskIds.length; i += 80) {
    const chunk = taskIds.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT task_id, field_id, value FROM task_field_values WHERE task_id IN (${chunk.map(() => '?').join(',')}) AND value IS NOT NULL`).bind(...chunk).all();
    for (const r of results) {
      if (!out.has(r.task_id)) out.set(r.task_id, {});
      out.get(r.task_id)[r.field_id] = parseJson(r.value, null);
    }
  }
  return out;
}

export async function createField(env, user, projectId, b) {
  const { project } = await projectAccess(env, user, projectId, 'manage');
  if (project.is_personal) throw bad('Your own list has no custom fields.');
  let def;
  try { def = cleanFieldDef(b); } catch (e) { throw bad(e.message); }
  const have = await projectFields(env, projectId);
  if (have.length >= MAX_FIELDS) throw bad(`A project can have up to ${MAX_FIELDS} fields.`);
  if (have.some((f) => f.name.toLowerCase() === def.name.toLowerCase())) throw bad('There is already a field with that name.');
  const f = { id: newId(), project_id: projectId, ...def, rank: rankAfter(have.length ? have[have.length - 1].rank : null) };
  await env.DB.prepare('INSERT INTO custom_fields (id, project_id, name, type, options, rank, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(f.id, projectId, f.name, f.type, JSON.stringify(f.options), f.rank, user.email, nowIso()).run();
  return f;
}

/** Rename, change the choices (a choice in use can't be removed), move (rank), or archive. */
export async function updateField(env, user, fieldId, b) {
  const row = await env.DB.prepare('SELECT * FROM custom_fields WHERE id = ? AND archived_at IS NULL').bind(fieldId).first();
  if (!row) throw notFound('Field not found.');
  await projectAccess(env, user, row.project_id, 'manage');
  if (b.archive) {
    await env.DB.prepare('UPDATE custom_fields SET archived_at = ? WHERE id = ?').bind(nowIso(), fieldId).run();
    return { ok: true };
  }
  const cur = shapeField(row);
  let def;
  try { def = cleanFieldDef({ name: 'name' in b ? b.name : cur.name, type: cur.type, options: 'options' in b ? b.options : cur.options }); } catch (e) { throw bad(e.message); }
  if (cur.type === 'select' || cur.type === 'multi') {
    const removed = cur.options.filter((o) => !def.options.includes(o));
    if (removed.length) {
      const { results } = await env.DB.prepare('SELECT value FROM task_field_values v JOIN tasks t ON t.id = v.task_id WHERE v.field_id = ? AND v.value IS NOT NULL AND t.trashed_at IS NULL').bind(fieldId).all();
      const used = new Set(results.flatMap((r) => [].concat(parseJson(r.value, []))));
      const inUse = removed.filter((o) => used.has(o));
      if (inUse.length) throw bad(`“${inUse[0]}” is still used by tasks. Change those tasks first.`);
    }
  }
  const rank = 'rank' in b ? (isRank(b.rank) ? b.rank : null) : cur.rank;
  if (!rank) throw bad('Bad position.');
  await env.DB.prepare('UPDATE custom_fields SET name = ?, options = ?, rank = ? WHERE id = ?').bind(def.name, JSON.stringify(def.options), rank, fieldId).run();
  return { ...cur, name: def.name, options: def.options, rank };
}

/**
 * Statements that set a task's field values ({ field id: value }) after checking each against its field, plus the
 * history entries. Throws 400 on an unknown field or a bad value. Used by updateTask and createTask.
 */
export async function fieldStatements(env, user, task, input, ts = nowIso()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Fields must be an object.');
  const ids = Object.keys(input).slice(0, 40);
  if (!ids.length) return { stmts: [], changes: [] };
  const defs = new Map((await projectFields(env, task.project_id)).map((f) => [f.id, f]));
  const current = (await fieldValues(env, [task.id])).get(task.id) || {};
  const domains = String(env.ALLOWED_EMAIL_DOMAINS || 'overyondr.com').split(',').map((d) => d.trim().toLowerCase());
  const stmts = [];
  const changes = [];
  for (const id of ids) {
    const f = defs.get(id);
    if (!f) throw bad('That field isn’t in this project.');
    const v = cleanFieldValue(f, input[id], { domains });
    if (v === undefined) throw bad(`That isn’t a valid value for “${f.name}”.`);
    const before = current[id] === undefined ? null : current[id];
    if (JSON.stringify(before) === JSON.stringify(v)) continue;
    stmts.push(env.DB.prepare(`INSERT INTO task_field_values (task_id, field_id, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(task_id, field_id) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .bind(task.id, id, v === null ? null : JSON.stringify(v), user.email, ts));
    changes.push({ field: 'custom', name: f.name, type: f.type, from: before, to: v });
  }
  return { stmts, changes };
}
