// Production first run (owner, 11 Dec 2026: "real configuration, no dummy data").
//
// The first time an app owner (OWNER_EMAILS) opens the app on a deployment whose FIRST_RUN_WORKSPACE var is set (only
// production's wrangler.jsonc sets it; never staging, never tests), and no workspace has ever existed, this creates
// that workspace with the owner as its owner and points Marketing Requests at it (Settings → Integrations: the
// workspace, and the built-in Campaign launch template for every request type, the same default staging uses).
// No projects, no tasks, no people other than the owner: the team adds those in the app.
//
// Idempotent and race-safe: a settings row `first_run` is claimed with INSERT OR IGNORE before anything is written, so
// it runs at most once per database, even with two tabs; once any workspace exists it never runs.
import { DEFAULT_TEMPLATE } from './integrations/requests.js';
import { audit, newId, nowIso, str } from './util.js';

export async function firstRun(env, user) {
  const name = str(env.FIRST_RUN_WORKSPACE, 80);
  if (!name || !user || user.app !== 'owner' || user.test) return null;
  if (String(env.STAGING || '') === '1') return null; // the staging twin has its own sample workspace
  const done = await env.DB.prepare("SELECT 1 AS x FROM settings WHERE key = 'first_run'").first();
  if (done) return null;
  const any = await env.DB.prepare('SELECT COUNT(*) AS n FROM workspaces').first();
  const ts = nowIso();
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value, updated_by, updated_at) VALUES ('first_run', ?, ?, ?)")
    .bind(any.n ? 'skipped' : 'done', user.email, ts).run();
  if (!claim.meta || claim.meta.changes !== 1 || any.n) return null;
  const id = newId();
  const set = (key, value) => env.DB.prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO NOTHING`).bind(key, value, user.email, ts);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO workspaces (id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(id, name, user.email, ts, ts),
    env.DB.prepare("INSERT INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, 'owner', ?, ?)").bind(id, user.email, user.email, ts),
    set('requests_workspace_id', id),
    set('requests_templates', JSON.stringify({ '*': DEFAULT_TEMPLATE })),
  ]);
  await audit(env.DB, user.email, 'workspace.first_run', id, { name });
  return { id, name };
}
