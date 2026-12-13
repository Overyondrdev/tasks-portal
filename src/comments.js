// Comments with @mentions and reactions, and attachments (private R2, served only to people who can see the task).
import { appRoleOf, projectAccess, taskAccess } from './access.js';
import { bad, forbidden, notFound } from './http.js';
import { notifyComment } from './inbox.js';
import { logActivity } from './tasks.js';
import { mentionsIn, plainText } from '../public/js/text.js';
import { namesFor } from './people.js';
import { newId, nowIso, str } from './util.js';

export const REACTIONS = ['👍', '🎉', '❤️', '👀', '✅', '😄'];
export const MAX_FILE = 25 * 1024 * 1024;

/** Only people who can see the task's project can be mentioned (others are left as plain text). */
async function canSeeProject(env, email, projectId) {
  const user = { email, app: await appRoleOf(env, email) };
  try { await projectAccess(env, user, projectId); return true; } catch { return false; }
}

export async function addComment(env, ctx, user, taskId, b) {
  const { task, project } = await taskAccess(env, user, taskId, 'view');
  if (project.is_personal) throw bad('Your board is just for you: it has no comments. Use the notes.');
  if (task.trashed_at) throw bad('This task is in the trash.');
  const body = str(b.body, 10000);
  if (!body) throw bad('Write a comment.');
  const mentioned = [];
  for (const e of mentionsIn(body)) if (e !== user.email && (await canSeeProject(env, e, task.project_id))) mentioned.push(e);
  const id = newId();
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO comments (id, task_id, author_email, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, taskId, user.email, body, ts),
    // Commenting on a task makes you a collaborator (you'll see replies); so does being mentioned.
    env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(taskId, user.email, user.email, ts),
    ...mentioned.map((e) => env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(taskId, e, user.email, ts)),
    env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, taskId),
  ]);
  // notifyComment reads the followers (now including the mentioned) and gives the mentioned only "mentioned".
  const names = await namesFor(env, mentionsIn(body));
  const plain = plainText(body, (e) => names.get(e));
  await notifyComment(env, ctx, { task, actor: user.email, mentions: mentioned, body: plain });
  return { id, task_id: taskId, author_email: user.email, body, created_at: ts, edited_at: null, reactions: {}, mentioned };
}

export async function editComment(env, user, id, b) {
  const c = await env.DB.prepare('SELECT * FROM comments WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  if (!c) throw notFound('Comment not found.');
  const { level } = await taskAccess(env, user, c.task_id, 'view');
  if (b.trash) {
    // Your own comment, or any comment for project admins. Kept, hidden (trashed_at), never deleted.
    if (c.author_email !== user.email && level !== 'manage') throw forbidden('You can only remove your own comments.');
    await env.DB.prepare('UPDATE comments SET trashed_at = ? WHERE id = ?').bind(nowIso(), id).run();
    return { ok: true };
  }
  if (c.author_email !== user.email) throw forbidden('You can only edit your own comments.');
  const body = str(b.body, 10000);
  if (!body) throw bad('Write a comment.');
  await env.DB.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').bind(body, nowIso(), id).run();
  return { ok: true };
}

/** Toggle a reaction: { emoji, on }. */
export async function react(env, user, id, b) {
  const c = await env.DB.prepare('SELECT task_id FROM comments WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  if (!c) throw notFound('Comment not found.');
  await taskAccess(env, user, c.task_id, 'view');
  if (!REACTIONS.includes(b.emoji)) throw bad('Pick one of the reactions.');
  if (b.on) await env.DB.prepare('INSERT OR IGNORE INTO reactions (comment_id, email, emoji, created_at) VALUES (?, ?, ?, ?)').bind(id, user.email, b.emoji, nowIso()).run();
  // A reaction is a toggle on a link row (scripts/check.mjs allows removing it).
  else await env.DB.prepare('DELETE FROM reactions WHERE comment_id = ? AND email = ? AND emoji = ?').bind(id, user.email, b.emoji).run();
  return { ok: true };
}

// ---------------------------------------------------------------- attachments

const SAFE_NAME = (n) => str(n, 200).replace(/[\u0000-\u001f"\\/]/g, '_') || 'file';

/** Upload: the file is the request body; its name in X-File-Name (URI-encoded), its type in Content-Type. */
export async function uploadAttachment(env, user, taskId, request) {
  const { task } = await taskAccess(env, user, taskId, 'edit');
  const size = Number(request.headers.get('content-length') || 0);
  if (size > MAX_FILE) throw bad('Files can be up to 25 MB.');
  const name = SAFE_NAME(decodeURIComponent(request.headers.get('x-file-name') || 'file'));
  const type = str(request.headers.get('content-type') || 'application/octet-stream', 120).split(';')[0] || 'application/octet-stream';
  const buf = await request.arrayBuffer();
  if (!buf.byteLength) throw bad('That file is empty.');
  if (buf.byteLength > MAX_FILE) throw bad('Files can be up to 25 MB.');
  const id = newId();
  const key = `att/${task.project_id}/${taskId}/${id}`;
  await env.FILES.put(key, buf, { httpMetadata: { contentType: type } });
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO attachments (id, task_id, name, content_type, size, r2_key, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, taskId, name, type, buf.byteLength, key, user.email, ts),
    env.DB.prepare('UPDATE tasks SET updated_at = ?, updated_by = ? WHERE id = ?').bind(ts, user.email, taskId),
  ]);
  await logActivity(env, user.email, task, 'attached', { name });
  return { id, name, content_type: type, size: buf.byteLength, uploaded_by: user.email, created_at: ts };
}

export async function trashAttachment(env, user, id) {
  const a = await env.DB.prepare('SELECT * FROM attachments WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  if (!a) throw notFound('File not found.');
  const { task } = await taskAccess(env, user, a.task_id, 'edit');
  await env.DB.prepare('UPDATE attachments SET trashed_at = ? WHERE id = ?').bind(nowIso(), id).run();
  await logActivity(env, user.email, task, 'removed_file', { name: a.name });
  return { ok: true };
}

// Images and PDFs open in the browser (sandboxed); everything else downloads.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf)$/;

/** GET /files/<attachment id>: only for people who can see the task. */
export async function serveAttachment(env, user, id, request) {
  const a = await env.DB.prepare('SELECT * FROM attachments WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  if (!a) throw notFound('File not found.');
  await taskAccess(env, user, a.task_id, 'view');
  const obj = await env.FILES.get(a.r2_key);
  if (!obj) throw notFound('File not found.');
  const inline = INLINE.test(a.content_type) && new URL(request.url).searchParams.get('download') == null;
  return new Response(obj.body, {
    headers: {
      'content-type': inline ? a.content_type : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${a.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      // A stored file can never run script in this site's origin.
      'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

