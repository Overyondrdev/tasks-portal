// The Inbox: the single place for alerts. Only what concerns you directly:
//   assigned    a task was given to you                         (action needed: may be emailed)
//   mentioned   someone @mentioned you                          (action needed: may be emailed)
//   comment     a reply on a task you follow
//   due_soon    your task is due today or tomorrow              (once per task and due date)
//   overdue     your task is overdue                            (once per task and due date)
//   unblocked   the last task yours was waiting for is done
//   completed   a task you created and gave to someone is done
//   review_request  a task was given to you while it is in Review: review / approve it (asked to act: emailed)
//   changes_requested  the Asset Library review asked for changes on your task's asset (asked to act: emailed)
//   ask_overdue     an ask to you is still open after two reminders (src/emailrule.js)
//   ask_unanswered  your ask is still open after two reminders (to the person who asked)
//   status_due  your project's weekly status update is due (project item, no task; src/status.js)
//   request_delivered  the request behind your project (you are its admin) was delivered in Marketing Requests while
//               tasks were still open: close them or archive the project (project item; src/integrations/requests.js)
// Bundled: one UNREAD row per person and task. New events on that task join it (kinds, actors and a count) instead
// of adding rows, in one atomic statement, so two events at once never make a duplicate. Never about your own actions.
// Opening the task marks its row read, which also cancels a pending mention email. Which events are emailed, and
// when, is the email rule's call (src/emailrule.js): asks right away, mentions 10 minutes later, the rest never.
import { ACTION_KINDS, prefsFor } from './prefs.js';
import { emailKindOf, queueEmail } from './emailrule.js';
import { appRoleOf, visibleProjects } from './access.js';
import { bad } from './http.js';
import { newId, nowIso, quietly, str } from './util.js';
import { namesFor } from './people.js';

// One unread row per (recipient, task): the partial unique index notifications_bundle (src/schema.js) makes the upsert
// below merge instead of insert.
const UPSERT = `INSERT INTO notifications (id, recipient, task_id, project_id, kinds, actors, events, last_kind, last_actor, snippet, action_needed, created_at, updated_at, email_due_at)
  VALUES (?1, ?2, ?3, ?4, json_array(?5), json_array(?6), 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
  ON CONFLICT(recipient, task_id) WHERE read_at IS NULL AND archived_at IS NULL DO UPDATE SET
    kinds = CASE WHEN EXISTS (SELECT 1 FROM json_each(notifications.kinds) WHERE value = json_extract(excluded.kinds, '$[0]')) THEN notifications.kinds
                 ELSE json_insert(notifications.kinds, '$[#]', json_extract(excluded.kinds, '$[0]')) END,
    actors = CASE WHEN json_extract(excluded.actors, '$[0]') IS NULL OR EXISTS (SELECT 1 FROM json_each(notifications.actors) WHERE value = json_extract(excluded.actors, '$[0]')) THEN notifications.actors
                  ELSE json_insert(notifications.actors, '$[#]', json_extract(excluded.actors, '$[0]')) END,
    events = notifications.events + 1,
    last_kind = excluded.last_kind,
    last_actor = excluded.last_actor,
    snippet = excluded.snippet,
    project_id = excluded.project_id,
    action_needed = MAX(notifications.action_needed, excluded.action_needed),
    email_due_at = COALESCE(notifications.email_due_at, excluded.email_due_at),
    updated_at = excluded.updated_at`;

/**
 * Tell people about something that happened to a task. Never fails the change that caused it.
 * { task (row), kind, actor (email or null), recipients: [email], snippet }
 */
export async function notifyTask(env, ctx, n) {
  return quietly('notify', () => notifyUnsafe(env, ctx, n), []);
}
async function notifyUnsafe(env, ctx, { task, kind, actor, asker, recipients, snippet }) {
  const people = [...new Set(recipients.filter(Boolean).map((e) => e.toLowerCase()))].filter((e) => e !== actor);
  if (!people.length) return [];
  const prefs = await prefsFor(env, people);
  const action = ACTION_KINDS.includes(kind);
  const ts = nowIso();
  const out = [];
  const stmts = [];
  for (const p of people) {
    const pr = prefs.get(p);
    if (!action && pr.off.includes(kind)) continue;
    // Only people who can still see the task's project hear about it, and the task's followers (they watch this task).
    const ok = (await canSee(env, p, task.project_id)) ||
      !!(await env.DB.prepare('SELECT 1 FROM task_followers WHERE task_id = ? AND email = ?').bind(task.id, p).first().catch(() => null));
    if (!ok) continue;
    stmts.push(env.DB.prepare(UPSERT).bind(newId(), p, task.id, task.project_id, kind, actor || null, str(snippet, 280), action ? 1 : 0, ts, ts, null));
    // (?1 id, ?2 recipient, ?3 task, ?4 project, ?5 kind, ?6 actor, ?7 snippet, ?8 action, ?9 created, ?10 updated, ?11 email due)
    out.push(p);
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (emailKindOf(kind)) {
    for (const p of out) await quietly('queue email', () => queueEmail(env, ctx, { recipient: p, kind, task, actor, asker, snippet, prefs: prefs.get(p) }));
  }
  return out;
}

const seeCache = new Map();
async function canSee(env, email, projectId) {
  const key = `${email}|${projectId}`;
  const hit = seeCache.get(key);
  if (hit && hit.at > Date.now() - 30000) return hit.ok;
  const user = { email, app: await appRoleOf(env, email) };
  const ok = (await visibleProjects(env, user)).some((p) => p.id === projectId);
  seeCache.set(key, { ok, at: Date.now() });
  if (seeCache.size > 2000) seeCache.clear();
  return ok;
}

/**
 * A project-level item (no task), e.g. the weekly status reminder. Not bundled (each is claimed once in notify_log by
 * its caller) and never "action needed". { project_id, kind, recipients, snippet }
 */
export async function notifyProject(env, { project_id: projectId, kind, recipients, snippet }) {
  return quietly('notify', async () => {
    const people = [...new Set(recipients.filter(Boolean).map((e) => e.toLowerCase()))];
    if (!people.length) return [];
    const prefs = await prefsFor(env, people);
    const ts = nowIso();
    const out = [];
    for (const p of people) {
      if (prefs.get(p).off.includes(kind) || !(await canSee(env, p, projectId))) continue;
      await env.DB.prepare(`INSERT INTO notifications (id, recipient, task_id, project_id, kinds, actors, events, last_kind, last_actor, snippet, action_needed, created_at, updated_at)
        VALUES (?, ?, NULL, ?, json_array(?), '[]', 1, ?, NULL, ?, 0, ?, ?)`).bind(newId(), p, projectId, kind, kind, str(snippet, 280), ts, ts).run();
      out.push(p);
    }
    return out;
  }, []);
}

/** The comment's recipients: @mentioned people get "mentioned", other followers get "comment" (never both). */
export async function notifyComment(env, ctx, { task, actor, mentions, body }) {
  const { results } = await env.DB.prepare('SELECT email FROM task_followers WHERE task_id = ?').bind(task.id).all();
  const followers = results.map((r) => r.email).filter((e) => !mentions.includes(e));
  const snippet = body.slice(0, 280);
  await notifyTask(env, ctx, { task, kind: 'mentioned', actor, recipients: mentions, snippet });
  await notifyTask(env, ctx, { task, kind: 'comment', actor, recipients: followers, snippet });
}

// ---------------------------------------------------------------- the Inbox API

export async function inboxList(env, user, { filter = 'all', limit = 100 } = {}) {
  const where = ['n.recipient = ?', 'n.archived_at IS NULL'];
  if (filter === 'unread') where.push('n.read_at IS NULL');
  const { results } = await env.DB.prepare(`SELECT n.*, t.title AS task_title, t.completed_at AS task_done, t.due_date AS task_due, t.trashed_at AS task_trashed,
      p.name AS project_name, p.color AS project_color
    FROM notifications n LEFT JOIN tasks t ON t.id = n.task_id LEFT JOIN projects p ON p.id = n.project_id
    WHERE ${where.join(' AND ')} ORDER BY n.read_at IS NOT NULL, n.updated_at DESC LIMIT ?`).bind(user.email, Math.min(200, limit)).all();
  const actors = results.flatMap((r) => JSON.parse(r.actors || '[]')).filter(Boolean);
  const names = await namesFor(env, actors);
  const items = results.filter((r) => !r.task_trashed).map((r) => ({
    id: r.id, task_id: r.task_id, project_id: r.project_id, task_title: r.task_id ? r.task_title || 'A task' : null, task_done: !!r.task_done, task_due: r.task_due,
    project_name: r.project_name, project_color: r.project_color, kinds: JSON.parse(r.kinds || '[]'),
    actors: JSON.parse(r.actors || '[]').filter(Boolean).map((e) => ({ email: e, name: names.get(e) })), events: r.events, snippet: r.snippet,
    last_kind: r.last_kind, last_actor: r.last_actor ? { email: r.last_actor, name: names.get(r.last_actor) } : null,
    action_needed: !!r.action_needed, created_at: r.created_at, updated_at: r.updated_at, read: !!r.read_at,
  }));
  return { items, unread: await unreadCount(env, user.email) };
}

export async function unreadCount(env, email) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE recipient = ? AND read_at IS NULL AND archived_at IS NULL').bind(email).first();
  return row ? row.n : 0;
}

/** Mark read: { ids: [...] } or { task_id } or { all: true }. */
export async function markRead(env, user, b) {
  const ts = nowIso();
  if (b.all) await env.DB.prepare('UPDATE notifications SET read_at = ? WHERE recipient = ? AND read_at IS NULL').bind(ts, user.email).run();
  else if (b.task_id) await env.DB.prepare('UPDATE notifications SET read_at = ? WHERE recipient = ? AND task_id = ? AND read_at IS NULL').bind(ts, user.email, str(b.task_id, 40)).run();
  else if (Array.isArray(b.ids) && b.ids.length) {
    const ids = b.ids.slice(0, 200).map((i) => str(i, 40));
    await env.DB.prepare(`UPDATE notifications SET read_at = ? WHERE recipient = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(ts, user.email, ...ids).run();
  } else throw bad('Say what to mark as read.');
  return { ok: true, unread: await unreadCount(env, user.email) };
}

/** Mark unread (one row). A row that would clash with a newer unread row for the same task is merged by reading it. */
export async function markUnread(env, user, id) {
  const row = await env.DB.prepare('SELECT task_id FROM notifications WHERE id = ? AND recipient = ?').bind(id, user.email).first();
  if (!row) return { ok: true };
  const clash = await env.DB.prepare('SELECT id FROM notifications WHERE recipient = ? AND task_id = ? AND read_at IS NULL AND archived_at IS NULL AND id != ?').bind(user.email, row.task_id, id).first();
  if (!clash) await env.DB.prepare('UPDATE notifications SET read_at = NULL WHERE id = ? AND recipient = ?').bind(id, user.email).run();
  return { ok: true, unread: await unreadCount(env, user.email) };
}

/** Archive (Done): out of the Inbox, still stored. */
export async function archive(env, user, b) {
  const ts = nowIso();
  if (b.all_read) await env.DB.prepare('UPDATE notifications SET archived_at = ? WHERE recipient = ? AND read_at IS NOT NULL AND archived_at IS NULL').bind(ts, user.email).run();
  else await env.DB.prepare('UPDATE notifications SET archived_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ? AND recipient = ?').bind(ts, ts, str(b.id, 40), user.email).run();
  return { ok: true, unread: await unreadCount(env, user.email) };
}
