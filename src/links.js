// Linked items: things that live in another Yondr tool (a Marketing Request, an Asset Library asset or its review, a
// feedback item), shown on a task with a link out. Yondr Tasks only shows them; the other tool stays the source of
// truth. The contract is in docs/SPEC.md "Linked items" (integration code under src/integrations/ relies on it):
//   { id, task_id, type, ref_id, url, title, status, created_by, created_at, updated_at }
// Same (task, type, ref_id) again = an update (idempotent). Removing sets removed_at; nothing is deleted.
import { taskAccess } from './access.js';
import { bad, notFound } from './http.js';
import { logActivity } from './tasks.js';
import { newId, nowIso, str } from './util.js';

export const LINK_TYPES = { request: 'Marketing request', asset: 'Asset', asset_review: 'Asset review', feedback: 'Feedback' };
const TYPE_RE = /^[a-z][a-z0-9_-]{1,30}$/;
const REF_RE = /^[\w.:-]{1,80}$/;

/** https:// on overyondrdev.com or one of its subdomains only. */
export function linkUrlOk(u) {
  try {
    const url = new URL(String(u));
    return url.protocol === 'https:' && (url.hostname === 'overyondrdev.com' || url.hostname.endsWith('.overyondrdev.com')) && !url.username && !url.password;
  } catch { return false; }
}

export function cleanLink(b, { partial = false } = {}) {
  const out = {};
  if (!partial || 'type' in b) { const t = str(b.type, 31); if (!TYPE_RE.test(t)) throw bad('A link needs a type (letters, digits, - or _).'); out.type = t; }
  if (!partial || 'ref_id' in b) { const r = str(b.ref_id, 80); if (!REF_RE.test(r)) throw bad('A link needs the item’s id (ref_id).'); out.ref_id = r; }
  if (!partial || 'url' in b) { if (!linkUrlOk(b.url)) throw bad('Links must be https:// on overyondrdev.com.'); out.url = new URL(b.url).toString().slice(0, 600); }
  if (!partial || 'title' in b) { const t = str(b.title, 200); if (!t) throw bad('A link needs a title.'); out.title = t; }
  if ('status' in b) out.status = b.status == null ? null : str(b.status, 40) || null;
  return out;
}

export const shapeLink = (r) => ({ id: r.id, task_id: r.task_id, type: r.type, ref_id: r.ref_id, url: r.url, title: r.title, status: r.status, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at });

export async function linksFor(env, taskId) {
  const { results } = await env.DB.prepare('SELECT * FROM task_links WHERE task_id = ? AND removed_at IS NULL ORDER BY created_at').bind(taskId).all();
  return results.map(shapeLink);
}

/** Link counts for many tasks: Map(task id → n). */
export async function linkCounts(env, taskIds) {
  const out = new Map();
  for (let i = 0; i < taskIds.length; i += 80) {
    const chunk = taskIds.slice(i, i + 80);
    const { results } = await env.DB.prepare(`SELECT task_id, COUNT(*) AS n FROM task_links WHERE task_id IN (${chunk.map(() => '?').join(',')}) AND removed_at IS NULL GROUP BY task_id`).bind(...chunk).all();
    for (const r of results) out.set(r.task_id, r.n);
  }
  return out;
}

/**
 * Add or update a linked item on a task (the person needs edit rights on it). Returns { link, created }.
 * For code in src/integrations/: the same checks as POST /api/tasks/:id/links.
 */
export async function upsertLink(env, user, taskId, b) {
  const { task } = await taskAccess(env, user, taskId, 'edit');
  if (task.trashed_at) throw bad('This task is in the trash. Restore it first.');
  const l = cleanLink(b);
  const ts = nowIso();
  const old = await env.DB.prepare('SELECT * FROM task_links WHERE task_id = ? AND type = ? AND ref_id = ?').bind(taskId, l.type, l.ref_id).first();
  if (old) {
    await env.DB.prepare('UPDATE task_links SET url = ?, title = ?, status = ?, updated_at = ?, removed_at = NULL WHERE id = ?')
      .bind(l.url, l.title, 'status' in l ? l.status : old.status, ts, old.id).run();
    if (old.removed_at) await logActivity(env, user.email, task, 'linked', { type: l.type, title: l.title });
    else if ('status' in l && l.status !== old.status) await logActivity(env, user.email, task, 'link_status', { type: l.type, title: l.title, status: l.status });
    await touch(env, user, taskId, ts);
    return { link: shapeLink(await env.DB.prepare('SELECT * FROM task_links WHERE id = ?').bind(old.id).first()), created: false };
  }
  const id = newId();
  await env.DB.prepare('INSERT INTO task_links (id, task_id, type, ref_id, url, title, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, taskId, l.type, l.ref_id, l.url, l.title, l.status || null, user.email, ts, ts).run();
  await logActivity(env, user.email, task, 'linked', { type: l.type, title: l.title });
  await touch(env, user, taskId, ts);
  return { link: shapeLink(await env.DB.prepare('SELECT * FROM task_links WHERE id = ?').bind(id).first()), created: true };
}

async function touch(env, user, taskId, ts) {
  await env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, taskId).run();
}

async function linkRow(env, user, linkId) {
  const row = await env.DB.prepare('SELECT * FROM task_links WHERE id = ? AND removed_at IS NULL').bind(linkId).first();
  if (!row) throw notFound('Link not found.');
  const { task } = await taskAccess(env, user, row.task_id, 'edit');
  return { row, task };
}

export async function updateLink(env, user, linkId, b) {
  const { row, task } = await linkRow(env, user, linkId);
  const l = cleanLink(b, { partial: true });
  const next = { url: l.url || row.url, title: l.title || row.title, status: 'status' in l ? l.status : row.status };
  const ts = nowIso();
  await env.DB.prepare('UPDATE task_links SET url = ?, title = ?, status = ?, updated_at = ? WHERE id = ?').bind(next.url, next.title, next.status, ts, linkId).run();
  if (next.status !== row.status) await logActivity(env, user.email, task, 'link_status', { type: row.type, title: next.title, status: next.status });
  await touch(env, user, task.id, ts);
  return { link: { ...shapeLink(row), ...next, updated_at: ts } };
}

export async function removeLink(env, user, linkId) {
  const { row, task } = await linkRow(env, user, linkId);
  const ts = nowIso();
  await env.DB.prepare('UPDATE task_links SET removed_at = ?, updated_at = ? WHERE id = ?').bind(ts, ts, linkId).run();
  await logActivity(env, user.email, task, 'unlinked', { type: row.type, title: row.title });
  await touch(env, user, task.id, ts);
  return { ok: true };
}

/**
 * The other tool says an item changed (status or title): update every task's link to it. No person, so no access
 * check: call it only from code that has already authenticated the other tool (a service binding, a signed request).
 */
export async function updateLinkStatus(env, { type, ref_id: refId, status, title }) {
  const t = str(type, 31);
  const r = str(refId, 80);
  if (!TYPE_RE.test(t) || !REF_RE.test(r)) throw bad('type and ref_id are required.');
  const { results } = await env.DB.prepare('SELECT * FROM task_links WHERE type = ? AND ref_id = ? AND removed_at IS NULL').bind(t, r).all();
  const ts = nowIso();
  const st = status == null ? null : str(status, 40) || null;
  const ti = title ? str(title, 200) : null;
  let changed = 0;
  for (const row of results) {
    if (row.status === st && (!ti || ti === row.title)) continue;
    await env.DB.prepare('UPDATE task_links SET status = ?, title = ?, updated_at = ? WHERE id = ?').bind(st, ti || row.title, ts, row.id).run();
    const task = await env.DB.prepare('SELECT id, project_id FROM tasks WHERE id = ?').bind(row.task_id).first();
    if (task) {
      await logActivity(env, 'automation', task, 'link_status', { type: t, title: ti || row.title, status: st });
      await env.DB.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').bind(ts, task.id).run();
    }
    changed++;
  }
  return { changed };
}
