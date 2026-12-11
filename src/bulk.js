// Bulk edit (List and Board: select several tasks, then change them together) and its Undo.
//   POST /api/tasks/bulk        { ids: [...≤200], set: { assignee?, due_date?, status?, priority?, section_id?, tags_add?, tags_remove?,
//                                 fields?, effort?, project_id?, trash? } }
//                               Each task goes through the ordinary rules (src/tasks.js: roles, history, alerts,
//                               automations), so a bulk edit is exactly N single edits. Tasks that can't change are
//                               listed with why; the others change. The way they were before is kept (bulk_ops).
//   POST /api/bulk/:id/undo     puts every changed task back as it was (the person who did it, within a day).
// Done → not done on Undo reopens the task; a recurring task's next one, made when it was done, stays.
import { bad, notFound } from './http.js';
import { hydrate, moveTaskToProject, trashTask, updateTask } from './tasks.js';
import { fieldValues } from './fields.js';
import { newId, nowIso, parseJson, str } from './util.js';

export const MAX_BULK = 200;
const SIMPLE = ['assignee', 'due_date', 'status', 'priority', 'section_id', 'effort'];

function summarize(set, n) {
  const what = [];
  if ('assignee' in set) what.push(set.assignee ? 'assignee' : 'removed assignee');
  if ('due_date' in set) what.push('due date');
  if ('status' in set) what.push('status');
  if ('priority' in set) what.push('priority');
  if ('section_id' in set) what.push('section');
  if ('effort' in set) what.push('effort');
  if (set.tags_add || set.tags_remove) what.push('tags');
  if (set.fields) what.push('fields');
  if (set.project_id) what.push('moved');
  if (set.trash) what.push('trashed');
  return `${n} ${n === 1 ? 'task' : 'tasks'}: ${what.join(', ')}`;
}

export async function bulkEdit(env, ctx, user, b) {
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map((i) => str(i, 40)).filter(Boolean))];
  if (!ids.length) throw bad('Select some tasks first.');
  if (ids.length > MAX_BULK) throw bad(`Up to ${MAX_BULK} tasks at once.`);
  const set = b.set && typeof b.set === 'object' ? b.set : {};
  const patch = Object.fromEntries(SIMPLE.filter((k) => k in set).map((k) => [k, set[k]]));
  const addTags = Array.isArray(set.tags_add) ? set.tags_add : [];
  const removeTags = Array.isArray(set.tags_remove) ? set.tags_remove.map((t) => String(t).toLowerCase()) : [];
  const fields = set.fields && typeof set.fields === 'object' ? set.fields : null;
  if (!Object.keys(patch).length && !addTags.length && !removeTags.length && !fields && !set.project_id && !set.trash) throw bad('Choose what to change.');

  const { results: rows } = await env.DB.prepare(`SELECT * FROM tasks WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const { results: tagRows } = await env.DB.prepare(`SELECT task_id, tag FROM task_tags WHERE task_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  const tags = new Map();
  for (const r of tagRows) { if (!tags.has(r.task_id)) tags.set(r.task_id, []); tags.get(r.task_id).push(r.tag); }
  const values = fields ? await fieldValues(env, ids) : new Map();

  const before = [];
  const failed = [];
  const changed = [];
  for (const id of ids) {
    const t = byId.get(id);
    if (!t) { failed.push({ id, error: 'Task not found.' }); continue; }
    const was = {
      id, project_id: t.project_id, section_id: t.section_id, rank: t.rank, assignee: t.assignee_email, due_date: t.due_date, status: t.status,
      priority: t.priority, effort: t.effort, tags: tags.get(id) || [], trashed: !!t.trashed_at,
      ...(fields ? { fields: Object.fromEntries(Object.keys(fields).map((f) => [f, ((values.get(id) || {})[f] ?? null)])) } : {}),
    };
    try {
      let any = false;
      if (set.trash) {
        if (!t.trashed_at) { await trashTask(env, user, id, true); any = true; }
      } else {
        if (set.project_id && set.project_id !== t.project_id) {
          const m = await moveTaskToProject(env, ctx, user, id, set.project_id);
          any = any || m.changed;
        }
        const p = { ...patch };
        if ('section_id' in p && set.project_id && set.project_id !== t.project_id) delete p.section_id; // the move chose its section
        if (addTags.length || removeTags.length) p.tags = [...new Set([...(tags.get(id) || []), ...addTags])].filter((g) => !removeTags.includes(g));
        if (fields && !set.project_id) p.fields = fields;
        if (Object.keys(p).length) {
          const r = await updateTask(env, ctx, user, id, p);
          any = any || r.changed;
        }
      }
      if (any) { before.push(was); changed.push(id); }
    } catch (e) {
      if (e && e.name === 'HttpError') failed.push({ id, title: t.title, error: e.message });
      else throw e;
    }
  }
  let undoId = null;
  if (before.length) {
    undoId = newId();
    await env.DB.prepare('INSERT INTO bulk_ops (id, actor, summary, before, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(undoId, user.email, summarize(set, before.length), JSON.stringify(before), nowIso()).run();
  }
  const { results: fresh } = changed.length
    ? await env.DB.prepare(`SELECT * FROM tasks WHERE id IN (${changed.map(() => '?').join(',')})`).bind(...changed).all()
    : { results: [] };
  return { changed: changed.length, failed, undo_id: undoId, tasks: await hydrate(env, fresh) };
}

/** Put the tasks of a bulk edit back as they were. */
export async function undoBulk(env, ctx, user, id) {
  const op = await env.DB.prepare('SELECT * FROM bulk_ops WHERE id = ? AND actor = ?').bind(str(id, 40), user.email).first();
  if (!op) throw notFound('Nothing to undo.');
  if (op.undone_at) throw bad('That was already undone.');
  if (Date.parse(op.created_at) < Date.now() - 24 * 3600000) throw bad('That change is too old to undo.');
  // Claim it first, so a double click undoes once.
  const claim = await env.DB.prepare('UPDATE bulk_ops SET undone_at = ? WHERE id = ? AND undone_at IS NULL').bind(nowIso(), op.id).run();
  if (!claim.meta || claim.meta.changes !== 1) throw bad('That was already undone.');
  const failed = [];
  let restored = 0;
  for (const was of parseJson(op.before, [])) {
    try {
      const now = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(was.id).first();
      if (!now) continue;
      if (now.trashed_at && !was.trashed) await trashTask(env, user, was.id, false);
      if (now.project_id !== was.project_id) await moveTaskToProject(env, ctx, user, was.id, was.project_id, { sectionId: was.section_id, rank: was.rank });
      const p = { assignee: was.assignee, due_date: was.due_date, status: was.status, priority: was.priority, effort: was.effort, tags: was.tags, section_id: was.section_id, rank: was.rank };
      if (was.fields) p.fields = was.fields;
      await updateTask(env, ctx, user, was.id, p);
      restored++;
    } catch (e) {
      if (e && e.name === 'HttpError') failed.push({ id: was.id, error: e.message }); else throw e;
    }
  }
  const ids = parseJson(op.before, []).map((w) => w.id);
  const { results: fresh } = ids.length ? await env.DB.prepare(`SELECT * FROM tasks WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all() : { results: [] };
  return { restored, failed, tasks: await hydrate(env, fresh) };
}
