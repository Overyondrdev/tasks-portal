// Desktop notifications when the app is closed (Web Push). Opt-in per person (Settings → "Notify me when the app is
// closed"), per browser (each browser that says yes is one subscription). Same calm rules as email:
//   - only "action needed" Inbox items (assigned to you, @mentioned), and only if you haven't read them in the app a
//     minute later;
//   - never in your quiet hours (they wait until the hours end), and nothing older than a day;
//   - bundled: one notification per person per run ("3 tasks need you"), newest first;
//   - clicking it opens the task (one item) or the Inbox (several).
// Sent by the background jobs (src/jobs.js). Off until the VAPID secrets exist (src/webpush.js pushReady).
import { bad } from './http.js';
import { inQuietHours, prefsFor } from './prefs.js';
import { namesFor } from './people.js';
import { captureEmails, isStaging } from './staging.js';
import { endpointOk, pushReady, sendPush } from './webpush.js';
import { newId, nowIso, quietly, str } from './util.js';

export function pushKey(env) {
  return { key: pushReady(env) ? env.VAPID_PUBLIC_KEY : null };
}

/** Save this browser's subscription ({ endpoint, keys: { p256dh, auth } }). */
export async function subscribe(env, user, b) {
  if (!pushReady(env)) throw bad('Desktop notifications aren’t set up yet.');
  const endpoint = str(b.endpoint, 1000);
  const keys = b.keys || {};
  if (!endpointOk(endpoint)) throw bad('That browser’s push service isn’t supported.');
  const p256dh = str(keys.p256dh, 200);
  const auth = str(keys.auth, 60);
  if (!/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,30}$/.test(auth)) throw bad('That subscription isn’t valid.');
  const ts = nowIso();
  // A browser's endpoint belongs to whoever subscribed it last (a shared computer, a new sign-in).
  await env.DB.prepare(`INSERT INTO push_subs (id, email, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, created_at = excluded.created_at, revoked_at = NULL`)
    .bind(newId(), user.email, endpoint, p256dh, auth, str(b.label, 80) || null, ts).run();
  return { ok: true };
}

export async function unsubscribe(env, user, b) {
  const endpoint = str(b.endpoint, 1000);
  if (endpoint) await env.DB.prepare('UPDATE push_subs SET revoked_at = ? WHERE endpoint = ? AND email = ? AND revoked_at IS NULL').bind(nowIso(), endpoint, user.email).run();
  else await env.DB.prepare('UPDATE push_subs SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').bind(nowIso(), user.email).run();
  return { ok: true };
}

export async function pushStatus(env, user) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE email = ? AND revoked_at IS NULL').bind(user.email).first();
  return { ready: pushReady(env), key: pushReady(env) ? env.VAPID_PUBLIC_KEY : null, browsers: row ? row.n : 0 };
}

/** Deliver to every live subscription of a person; forget the ones the push service says are gone. */
export async function deliver(env, email, message, { fetcher } = {}) {
  const { results } = await env.DB.prepare('SELECT * FROM push_subs WHERE email = ? AND revoked_at IS NULL').bind(email).all();
  if (isStaging(env)) await captureEmails(env, [{ kind: 'push', to: email, subject: `[push] ${message.title}`, text: `${message.body}\n${message.url}` }]);
  let sent = 0;
  for (const s of results) {
    const r = await quietly('push', () => sendPush(env, s, message, fetcher ? { fetcher } : {}), { ok: false, gone: false });
    if (r.ok) { sent++; await env.DB.prepare('UPDATE push_subs SET last_ok_at = ? WHERE id = ?').bind(nowIso(), s.id).run(); }
    if (r.gone) await env.DB.prepare('UPDATE push_subs SET revoked_at = ? WHERE id = ?').bind(nowIso(), s.id).run();
  }
  return sent;
}

/** "Send a test notification" from Settings: right away, to this person's browsers only. */
export async function testPush(env, user) {
  if (!pushReady(env)) throw bad('Desktop notifications aren’t set up yet.');
  const sent = await deliver(env, user.email, { title: 'Yondr Tasks', body: 'Desktop notifications are on. This is what they look like.', url: '/inbox', tag: 'test' });
  return { sent };
}

const LINE = { assigned: 'assigned you', mentioned: 'mentioned you' };

/**
 * Pure: the notification for a person's waiting items (newest first): one item → its task, several → the Inbox.
 * items: [{ id, task_id, task_title, kinds, actor_name }]
 */
export function bundle(items) {
  if (items.length === 1) {
    const it = items[0];
    const what = it.kinds.filter((k) => LINE[k]).map((k) => LINE[k]).join(' and ') || 'needs you';
    return { title: it.task_title || 'Yondr Tasks', body: `${it.actor_name || 'Someone'} ${what}`, url: `/t/${it.task_id}`, tag: `task-${it.task_id}` };
  }
  const names = items.slice(0, 2).map((i) => `“${i.task_title}”`).join(', ');
  return { title: `${items.length} tasks need you`, body: `${names}${items.length > 2 ? ` and ${items.length - 2} more` : ''}`, url: '/inbox', tag: 'inbox' };
}

/** The background job: bundle and send what is waiting. */
export async function pushPending(env, now = new Date(), { fetcher } = {}) {
  if (!pushReady(env)) return 0;
  const ripe = new Date(now.getTime() - 60000).toISOString();
  const fresh = new Date(now.getTime() - 24 * 3600000).toISOString();
  const { results } = await env.DB.prepare(`SELECT n.id, n.recipient, n.task_id, n.kinds, n.last_actor, t.title AS task_title FROM notifications n
    JOIN tasks t ON t.id = n.task_id JOIN push_subs s ON s.email = n.recipient AND s.revoked_at IS NULL
    WHERE n.action_needed = 1 AND n.read_at IS NULL AND n.archived_at IS NULL AND n.pushed_at IS NULL AND n.updated_at <= ? AND n.updated_at >= ?
    GROUP BY n.id ORDER BY n.recipient, n.updated_at DESC LIMIT 300`).bind(ripe, fresh).all();
  if (!results.length) return 0;
  const prefs = await prefsFor(env, results.map((r) => r.recipient));
  const names = await namesFor(env, results.map((r) => r.last_actor).filter(Boolean));
  const byPerson = new Map();
  for (const r of results) {
    const p = prefs.get(r.recipient);
    if (!p.push || inQuietHours(p, now)) continue;
    if (!byPerson.has(r.recipient)) byPerson.set(r.recipient, []);
    byPerson.get(r.recipient).push({ id: r.id, task_id: r.task_id, task_title: r.task_title, kinds: JSON.parse(r.kinds || '[]'), actor_name: r.last_actor ? names.get(r.last_actor) : null });
  }
  let sent = 0;
  for (const [email, items] of byPerson) {
    // Claimed first, so two runs never push the same items twice.
    const ids = items.map((i) => i.id);
    await env.DB.prepare(`UPDATE notifications SET pushed_at = ? WHERE id IN (${ids.map(() => '?').join(',')}) AND pushed_at IS NULL`).bind(now.toISOString(), ...ids).run();
    if (await deliver(env, email, bundle(items), { fetcher })) sent++;
  }
  return sent;
}
