// Yondr Ops.
//   GET /api/ops/health  token-only deep check (X-Ops-Token = the OPS_HEALTH_TOKEN secret): one `SELECT 1`, answers
//                        { ok, db_ms } and nothing else (no personal data). 401 without the right token.
//   GET /api/ops/roles   the app's roles and who holds them (owners from OWNER_EMAILS are listed, locked)
//   PUT /api/ops/roles   { email, role }  role: 'admin' | 'owner' | null (= no app role)
// Roles: owner's decision (4 Dec 2026), "ops should have control over the entire site and all portals and profiles".
// Ops forwards only the signed-in person's own yondr_session over its service binding; only an OWNER of this app may
// read or change roles here. CSRF: PUT needs X-Yondr-Tasks: 1 and Origin https://ops.overyondrdev.com (./http.js
// accepts that origin on this path only). Never locks out: OWNER_EMAILS owners can't be changed, nobody changes their
// own role from Ops, the last owner stays. Every change is audited with "via": "ops". Workspace and project roles
// stay inside the app (workspace admins manage them).
import { ownerList } from './access.js';
import { forbidden, HttpError, json } from './http.js';
import { audit, EMAIL_RE, nowIso, safeEqual, str } from './util.js';

export async function opsHealth(request, env) {
  if (!env.OPS_HEALTH_TOKEN || !safeEqual(request.headers.get('x-ops-token') || '', env.OPS_HEALTH_TOKEN)) {
    return json({ error: 'Missing or wrong X-Ops-Token.' }, 401);
  }
  const t = Date.now();
  try {
    await env.DB.prepare('SELECT 1').first();
    return json({ ok: true, db_ms: Date.now() - t });
  } catch {
    return json({ ok: false, db_ms: Date.now() - t }, 503);
  }
}

export const ROLES = [
  { id: 'admin', label: 'Admin', admin: true },
  { id: 'owner', label: 'Owner', admin: true },
];
const HINT = 'Everyone signed in can use Yondr Tasks in the workspaces they belong to. Admins create workspaces and manage any workspace’s members; owners can do everything. Owners set in the site’s settings can’t be changed here.';

async function people(env) {
  const owners = ownerList(env);
  const { results } = await env.DB.prepare('SELECT email, role, name, added_by, added_at FROM roles ORDER BY role DESC, email').all();
  const list = results.filter((r) => !owners.includes(r.email))
    .map((r) => ({ email: r.email, name: r.name || null, role: r.role, locked: null, granted_by: r.added_by || null, granted_at: r.added_at || null }));
  return [...owners.map((e) => ({ email: e, name: null, role: 'owner', locked: 'secret', granted_by: null, granted_at: null })), ...list];
}

/** Why this change may not happen, as [status, message], or null. Pure (tests). */
export function opsRoleProblem({ actorEmail, targetEmail, secretOwner, current, next, owners }) {
  if (secretOwner) return [409, 'This owner is set in the site’s settings (OWNER_EMAILS) and can’t be changed here.'];
  if (targetEmail === actorEmail) return [403, 'You can’t change your own role from Ops. Ask another owner.'];
  if (next !== null && !ROLES.some((r) => r.id === next)) return [400, 'Choose Admin, Owner or No role.'];
  if (current === 'owner' && next !== 'owner' && owners <= 1) return [409, 'This is the last owner. Make someone else an owner first.'];
  return null;
}

export async function opsRoles(request, env, user) {
  if (user.app !== 'owner') throw forbidden('Only owners of Yondr Tasks can manage its roles from Ops.');
  if (request.method === 'GET') return { portal: 'tasks', roles: ROLES, none_label: 'No app role', hint: HINT, people: await people(env) };
  if (request.method !== 'PUT') throw new HttpError(405, 'Method not allowed');
  const b = await request.json().catch(() => ({}));
  const email = str(b && b.email, 200).toLowerCase();
  const next = !b || b.role === null || b.role === '' || b.role === undefined ? null : str(b.role, 20);
  const domains = String(env.ALLOWED_EMAIL_DOMAINS || 'overyondr.com').split(',').map((d) => d.trim().toLowerCase());
  if (!EMAIL_RE.test(email) || !domains.includes(email.split('@')[1])) throw new HttpError(400, 'Pick a Yondr colleague (an @overyondr.com address).');
  const secret = ownerList(env);
  const row = await env.DB.prepare('SELECT role FROM roles WHERE email = ?').bind(email).first();
  const current = row ? row.role : null;
  const owners = secret.length + (await env.DB.prepare("SELECT COUNT(*) AS n FROM roles WHERE role = 'owner'").first()).n;
  const problem = opsRoleProblem({ actorEmail: user.email, targetEmail: email, secretOwner: secret.includes(email), current, next, owners });
  if (problem) throw new HttpError(problem[0], problem[1]);
  if (current === next) return { ok: true, changed: false, people: await people(env) };
  if (next) {
    await env.DB.prepare('INSERT INTO roles (email, role, name, added_by, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = excluded.added_at')
      .bind(email, next, null, user.email, nowIso()).run();
    await audit(env.DB, user.email, 'role.set', email, { from: current || 'none', to: next, via: 'ops' });
  } else {
    // roles is a link table (scripts/check.mjs allows removing a role).
    await env.DB.prepare('DELETE FROM roles WHERE email = ?').bind(email).run();
    await audit(env.DB, user.email, 'role.remove', email, { from: current, via: 'ops' });
  }
  return { ok: true, changed: true, people: await people(env) };
}
