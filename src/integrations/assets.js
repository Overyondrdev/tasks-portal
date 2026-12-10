// Asset Library reviews on tasks (docs/SPEC.md "Integrations"; README "Integrations").
//
// A task can link to an Asset Library asset (paste its link, or pick from recent assets the person can see). The link
// is a linked item (docs/SPEC.md "Linked items": type 'asset', ref_id = the asset id). The task shows the asset's
// thumbnail, version, review state (In review / Changes requested / Approved) and comment count, read from the library
// over the ASSETS service binding (production yondr-asset-library, staging its twin) AS THE PERSON: only their
// yondr_session (on staging also the staging test session) is forwarded, and the library answers only what they may
// see there (asset-library GET /api/linked/assets/:id, which asks the feedback tool, where the review lives, as the same
// person). Nothing is ever downloaded through here: no file URLs, only the thumbnail, proxied through this Worker.
//
// The review result moves the task, when someone who can see both looks at it (opening the task, polling it while it is
// open, or the project's Assets refresh):
//   Approved (for the asset's CURRENT version)  → the task moves to Done
//   Changes requested                            → the task moves back to Doing, and its assignee is told (Inbox)
// with an activity line ("Asset Library review: Approved, v3"). Each review result (state, version, time) moves a task
// at most once (asset_watch.applied), results from before the link are ignored, and a result never overrides a person:
// if someone moved the task after the result, it stays where they put it. The move itself makes no new review result,
// so nothing can loop.
//
// No unattended (cron) check: the review state lives in the feedback tool, which answers only for a signed-in person,
// and this Worker holds nobody's session. docs/SPEC.md "Integrations" has the option (a binding-only entrypoint there).
import { taskAccess } from '../access.js';
import { bad, HttpError } from '../http.js';
import { notifyTask } from '../inbox.js';
import { logActivity, updateTask } from '../tasks.js';
import { nowIso, quietly } from '../util.js';
import { updateLinkStatus, upsertLink } from '../links.js';

const ASSETS_ORIGIN = 'https://assets.overyondrdev.com'; // not used for routing over a binding
const TIMEOUT_MS = 4000;
const ID_RE = /^[a-z0-9]{1,40}$/;
export const SYSTEM = 'asset-library'; // the actor of review-result moves (shown as "Asset Library")
const MAX_ASSETS_PER_TASK = 12;

/** The Cookie header to forward: the Yondr session (and on staging the test session) only. Pure. */
export function forwardCookie(header, staging = false) {
  const names = staging ? ['yondr_session', 'yondr_test_session'] : ['yondr_session'];
  return String(header || '').split(/;\s*/).filter((c) => names.includes(c.split('=')[0].trim())).join('; ');
}
export const libraryBase = (env) => String(env.ASSETS_URL || 'https://assets.overyondrdev.com').replace(/\/+$/, '');

/** The asset id in a pasted link (/a/<id>/<slug> on the library's own host) or a bare id; null otherwise. Pure. */
export function assetIdFrom(input, env = {}) {
  const s = String(input || '').trim();
  if (ID_RE.test(s)) return s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const base = new URL(libraryBase(env));
  if (u.protocol !== 'https:' || u.host !== base.host) return null;
  const m = /^\/a\/([a-z0-9]{1,40})(?:\/[a-z0-9-]*)?\/?$/.exec(u.pathname);
  return m ? m[1] : null;
}

async function askLibrary(env, request, path, accept = 'application/json') {
  const binding = env.ASSETS;
  const cookie = forwardCookie(request && request.headers.get('cookie'), env.STAGING === '1');
  if (!binding || typeof binding.fetch !== 'function' || !cookie) return null;
  try {
    return await binding.fetch(new Request(ASSETS_ORIGIN + path, { headers: { cookie, accept, 'user-agent': 'yondr-tasks' }, signal: AbortSignal.timeout(TIMEOUT_MS) }));
  } catch (e) {
    console.error('asset library unreachable', e && e.message);
    return null;
  }
}

/** One asset as this person sees it in the library, shaped for a task; { status: 404 | 'unreachable' } otherwise. */
export async function assetFor(env, request, id) {
  if (!ID_RE.test(String(id || ''))) return { status: 404 };
  const res = await askLibrary(env, request, `/api/linked/assets/${id}`);
  if (!res) return { status: 'unreachable' };
  if (res.status === 404 || res.status === 403) return { status: 404 };
  if (!res.ok) return { status: 'unreachable' };
  const b = await res.json().catch(() => null);
  const a = b && b.asset;
  if (!a || a.id !== id) return { status: 'unreachable' };
  const base = libraryBase(env);
  const safe = (u) => (typeof u === 'string' && u.startsWith(base + '/') && !/[\s"'<>]/.test(u) ? u : null);
  const r = a.review && typeof a.review.state === 'string' ? a.review : null;
  return {
    status: 200,
    asset: {
      id: a.id, title: String(a.title || 'Asset').slice(0, 200), variant: a.variant ? String(a.variant).slice(0, 80) : null, type: a.type || null,
      published: !!a.published, url: safe(a.url) || `${base}/a/${a.id}`, review_url: safe(a.review_url) || `${base}/a/${a.id}#review`,
      thumb: a.thumb_url ? `/api/integrations/assets/${a.id}/thumb` : null,
      version: a.version ? { number: Number(a.version.number) || 1, count: Number(a.version.count) || 1, id: String(a.version.id || '') } : null,
      review: r ? { state: r.state, label: String(r.label || r.state).slice(0, 40), version_id: r.version_id || null, current: r.current !== false, at: r.at || null } : null,
      comments: a.comments ? { total: Number(a.comments.total) || 0, open: Number(a.comments.open) || 0 } : null,
    },
  };
}

/** The chip a task's link shows for an asset. Pure. */
export const statusChip = (asset) => (asset.review ? asset.review.label : asset.published ? 'Published' : 'Draft');

/** A review result as one string: the same result read twice is the same key. Pure. */
export const resultKey = (review) => (review ? `${review.state}:${review.version_id || ''}:${review.at || ''}` : null);

/** Remember an asset on a task (the baseline for review results). Idempotent. */
export async function rememberAsset(env, taskId, assetId, by, seen = null) {
  const ts = nowIso();
  await env.DB.prepare('INSERT OR IGNORE INTO asset_watch (task_id, asset_id, linked_at, linked_by, seen, seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(taskId, assetId, ts, by, seen, seen ? ts : null).run();
}

/**
 * Pure: what a review result does to a task. Answers 'done' | 'doing' | null.
 * `watch` = the asset_watch row; `movedByPersonAfter` = someone moved the task's status after the result.
 */
export function decide({ review, task, watch, movedByPersonAfter }) {
  if (!review || !review.current || task.trashed_at) return null;
  const key = resultKey(review);
  if (watch.applied === key) return null;
  if (review.at && watch.linked_at && review.at < watch.linked_at) return null; // the result was there before the link
  if (movedByPersonAfter) return null;
  if (review.state === 'approved') return task.status === 'done' ? null : 'done';
  if (review.state === 'changes_requested') return task.status === 'doing' ? null : 'doing';
  return null;
}

/** Apply a fresh review result to one task (at most once per result; never over a person's later move). */
export async function applyReview(env, ctx, taskId, asset) {
  const watch = await env.DB.prepare('SELECT * FROM asset_watch WHERE task_id = ? AND asset_id = ?').bind(taskId, asset.id).first();
  if (!watch) return null;
  const key = resultKey(asset.review);
  if (key === watch.seen) return null;
  await env.DB.prepare('UPDATE asset_watch SET seen = ?, seen_at = ? WHERE task_id = ? AND asset_id = ?').bind(key, nowIso(), taskId, asset.id).run();
  const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(taskId).first();
  if (!task) return null;
  const r = asset.review;
  let moved = false;
  if (r && r.at) {
    const later = await env.DB.prepare(`SELECT 1 FROM activity WHERE task_id = ? AND created_at > ? AND actor != ?
      AND (action IN ('completed', 'reopened') OR (action = 'changed' AND json_extract(detail, '$.field') = 'status')) LIMIT 1`).bind(taskId, r.at, SYSTEM).first();
    moved = !!later;
  }
  const to = decide({ review: r, task, watch, movedByPersonAfter: moved });
  if (!to) {
    // A person moved the task after this result: the result is used up (it never moves the task later either).
    if (moved) await env.DB.prepare('UPDATE asset_watch SET applied = ?, applied_at = ? WHERE task_id = ? AND asset_id = ?').bind(key, nowIso(), taskId, asset.id).run();
    return null;
  }
  // Claim the result first, so two viewers at the same moment move the task once.
  const claim = await env.DB.prepare('UPDATE asset_watch SET applied = ?, applied_at = ? WHERE task_id = ? AND asset_id = ? AND (applied IS NULL OR applied != ?)')
    .bind(key, nowIso(), taskId, asset.id, key).run();
  if (!claim.meta || claim.meta.changes !== 1) return null;
  const actor = { email: SYSTEM, name: 'Asset Library', app: 'owner', integration: 'assets' };
  await updateTask(env, ctx, actor, taskId, { status: to });
  const row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(taskId).first();
  const v = asset.version ? `v${asset.version.number}` : null;
  await logActivity(env, SYSTEM, row, 'review_result', { asset: asset.title, asset_id: asset.id, state: r.state, label: r.label, version: v, to });
  if (to === 'doing' && row.assignee_email) {
    await notifyTask(env, ctx, { task: row, kind: 'changes_requested', actor: SYSTEM, recipients: [row.assignee_email], snippet: `Changes requested on ${asset.title}${v ? ` (${v})` : ''}` });
  }
  return to;
}

// ---------------------------------------------------------------- API (as the person)

/** GET /api/integrations/assets?q= : recent assets the person can see in the library (the picker). */
export async function recentAssets(env, request, q) {
  const qs = new URLSearchParams({ limit: '20', ...(q ? { q: String(q).slice(0, 80) } : {}) });
  const res = await askLibrary(env, request, `/api/linked/assets?${qs}`);
  if (!res || !res.ok) return { assets: [], reachable: false };
  const b = await res.json().catch(() => null);
  const base = libraryBase(env);
  return {
    reachable: true,
    assets: (b && Array.isArray(b.assets) ? b.assets : []).filter((a) => a && ID_RE.test(String(a.id))).slice(0, 20).map((a) => ({
      id: a.id, title: String(a.title || 'Asset').slice(0, 200), variant: a.variant || null, type: a.type || null, status: a.status || null,
      url: typeof a.url === 'string' && a.url.startsWith(base + '/') ? a.url : `${base}/a/${a.id}`,
      thumb: a.thumb_url ? `/api/integrations/assets/${a.id}/thumb` : null, version_number: a.version_number || null,
    })),
  };
}

/** GET /api/integrations/assets/:id/thumb : the thumbnail as the person (an image or a plain 404). */
export async function assetThumb(env, request, id) {
  const nf = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  if (!ID_RE.test(String(id || ''))) return nf();
  const res = await askLibrary(env, request, `/files/a/${id}/thumb`, 'image/*');
  const type = res ? res.headers.get('content-type') || '' : '';
  if (!res || !res.ok || !/^image\/(png|jpeg|webp|gif|avif|svg\+xml)/.test(type)) return nf();
  return new Response(res.body, {
    headers: { 'content-type': type, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox" },
  });
}

/** POST /api/tasks/:id/assets { asset: link or id } : link an asset the person can see (edit rights on the task). */
export async function linkAsset(env, ctx, user, request, taskId, b) {
  const { task } = await taskAccess(env, user, taskId, 'edit');
  if (task.trashed_at) throw bad('This task is in the trash. Restore it first.');
  const id = assetIdFrom(b && b.asset, env);
  if (!id) throw bad('Paste a link to an asset in the Asset Library (assets.overyondrdev.com/a/…).');
  const got = await assetFor(env, request, id);
  if (got.status === 404) throw bad('That asset doesn’t exist in the Asset Library, or you can’t see it there.', { code: 'asset_not_found' });
  if (got.status !== 200) throw new HttpError(503, 'The Asset Library can’t be reached right now. Try again in a minute.');
  const a = got.asset;
  const { link } = await upsertLink(env, user, taskId, { type: 'asset', ref_id: a.id, url: a.url, title: a.variant ? `${a.title} (${a.variant})` : a.title, status: statusChip(a) });
  // The baseline: the review result as it is now never moves the task; only a later one does.
  await rememberAsset(env, taskId, a.id, user.email, resultKey(a.review));
  return { link, asset: a };
}

/** GET /api/tasks/:id/assets : the task's linked assets as this person sees them, applying new review results. */
export async function taskAssets(env, ctx, user, request, taskId) {
  await taskAccess(env, user, taskId);
  const { results } = await env.DB.prepare(`SELECT id, ref_id, title, url, status FROM task_links WHERE task_id = ? AND type = 'asset' AND removed_at IS NULL
    ORDER BY created_at LIMIT ${MAX_ASSETS_PER_TASK}`).bind(taskId).all().catch(() => ({ results: [] }));
  const items = await Promise.all(results.map(async (l) => {
    const got = await assetFor(env, request, l.ref_id);
    if (got.status !== 200) return { link_id: l.id, id: l.ref_id, title: l.title, url: l.url, status: l.status, visible: false, reachable: got.status !== 'unreachable' };
    const a = got.asset;
    // Older links (made before the watch existed, e.g. from Marketing Requests) get their baseline now.
    await rememberAsset(env, taskId, a.id, user.email);
    const moved = await quietly('review result', () => applyReview(env, ctx, taskId, a), null);
    const chip = statusChip(a);
    if (chip !== l.status) await quietly('link status', () => updateLinkStatus(env, { type: 'asset', ref_id: a.id, status: chip }));
    return { link_id: l.id, visible: true, reachable: true, moved, ...a };
  }));
  const task = await env.DB.prepare('SELECT status, completed_at FROM tasks WHERE id = ?').bind(taskId).first();
  return { assets: items, task: task ? { status: task.status, done: !!task.completed_at } : null };
}

