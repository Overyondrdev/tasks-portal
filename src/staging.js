// The staging twin (https://staging-tasks.overyondrdev.com, `wrangler deploy --env staging`). Everything here is OFF
// unless the Worker runs with STAGING = "1", which only `env.staging` in wrangler.jsonc sets (scripts/check-staging.mjs
// fails the build if the production config ever gets it). In production every /__staging/ path is a plain 404 and the
// test sign-in below never runs.
//
// What staging adds:
//   - A test sign-in for the fictional people in ./test-people.js: a `yondr_test_session` cookie (this host only), signed
//     with a staging-only key pair and verified by the UNCHANGED ./yondr-session.js, given the staging PUBLIC key
//     (STAGING_TEST_JWK) instead of the real one. Production has no STAGING_TEST_JWK, so it can't accept one.
//   - Test sign-ins are handed out by POST /__staging/test-login to (a) the end-to-end tests, holding a CI key (the
//     GitHub secret STAGING_TEST_SESSION_KEY; only its SHA-256 is stored here), or (b) an owner signed in for real
//     (OWNER_EMAILS), who wants to try the app as someone else ("Try it as someone else").
//   - Two databases: DB, the DEMO the owner and the team review (reset only by an owner's "Reset the demo"), and
//     DB_E2E, the end-to-end tests' own. Every request carrying a CI key, or a test session minted with one, runs
//     against DB_E2E (scopedEnv below), with its files under e2e/ in the bucket. A test run never touches the demo.
//   - POST /__staging/reset (CI key): empties the TESTS' database (and their e2e/ files), then loads the sample
//     workspace there (src/sample.js: fictional people, projects and tasks).
//   - POST /__staging/run-jobs (CI key): runs the background jobs now (due alerts, pending emails, digests).
//   - Nothing leaves staging: every email is kept in the Outbox (/__staging/outbox) instead of being sent.
//   - A "STAGING · test data" ribbon on every page, and [STAGING] in the tab title.
//   - Marketing Requests' twin (one database for its demo AND its tests) calls in over its binding: while its database
//     holds its end-to-end tests' data it says so (x-staging-scope: e2e) and lands in DB_E2E (requestsLinkEnv); its
//     demo reseeds make new link ids for the same demo requests, so a new link reuses the demo project of the same
//     title (reuseDemoProject), and after a reseed it sends the link ids it still has, so the rest go (tidyRequestProjects).
//   - The owner's role bar and walkthrough (src/staging-roles.js): switch the whole app to a fictional person for each
//     account type (Marketing lead, Designer, Copywriter, Requester, Manager) and back; /__staging/flows has each
//     role's steps, the cross-tool flow with the other twins, and "Reset the demo".
// Local development (`npm run dev` = this twin on localhost with DEV_EMAIL): the CI key is not needed, because DEV_EMAIL
// already signs you in as anyone on your own machine; the twin's database is then the local one.
// Staging-only tables (staging_test_keys, staging_outbox) are created here, never in production's database.
import { json } from './http.js';
import { loadSample } from './sample.js';
import { TEST_EMAILS, TEST_PEOPLE, testPerson } from './test-people.js';
import { sha256Hex, trimSlashes } from './util.js';
import { peerTestUser } from './integrations/staging-peers.js';
import { crossToolFlow, OWNER_STAND_IN_COOKIE, ownerStandIn, ROLE_PEOPLE, ROLEBAR_CSS, ROLEBAR_JS, SAMPLE_REQUEST, walkthrough } from './staging-roles.js';
import { loginUrl, readCookie, SESSION_AUDIENCE, SESSION_ISSUER, verifySession, yondrUser } from './yondr-session.js';

export const TEST_COOKIE = 'yondr_test_session';
const TEST_SESSION_SECONDS = 2 * 3600;
const KEY_HEADER = 'x-staging-key';
const REPO = 'Overyondrdev/tasks-portal';

export const isStaging = (env) => !!env && env.STAGING === '1';
export const E2E_SCOPE = 'e2e';

/** The end-to-end tests' files: the same bucket, under e2e/ (so their reset never removes a demo file). */
function prefixedBucket(bucket, prefix) {
  return {
    put: (k, ...a) => bucket.put(prefix + k, ...a),
    get: (k, ...a) => bucket.get(prefix + k, ...a),
    head: (k, ...a) => bucket.head(prefix + k, ...a),
    delete: (keys) => bucket.delete(Array.isArray(keys) ? keys.map((k) => prefix + k) : prefix + keys),
    list: async (o = {}) => {
      const page = await bucket.list({ ...o, prefix: prefix + (o.prefix || '') });
      return { ...page, objects: page.objects.map((x) => ({ ...x, key: x.key.slice(prefix.length) })) };
    },
  };
}

function claimsOf(token) {
  try {
    const p = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(p + '='.repeat((4 - (p.length % 4)) % 4)));
  } catch { return {}; }
}

/**
 * Staging only: which database this request works on. The tests' (DB_E2E) when it carries a CI key, or a test session
 * (or the owner stand-in) that was minted with one, and only after its signature checks out; the demo (DB) otherwise.
 * Production, local development and a twin without DB_E2E get env unchanged.
 */
export async function scopedEnv(request, env) {
  if (!isStaging(env) || !env.DB_E2E || devLocal(request, env)) return env;
  // The cross-tool test (e2e/integrations.spec.mjs) asks for the demo on purpose: the other twins reach this one over
  // their service bindings, which always land in the demo. It is opt-in (E2E_DEMO=1) and never resets the demo.
  if (request.headers.get('x-staging-scope') === 'demo') return env;
  let e2e = !!request.headers.get(KEY_HEADER);
  if (!e2e && env.STAGING_TEST_JWK) {
    for (const name of [TEST_COOKIE, OWNER_STAND_IN_COOKIE]) {
      const token = readCookie(request, name);
      if (!token) continue;
      const ok = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
      if (ok && claimsOf(token).scope === E2E_SCOPE) { e2e = true; break; }
    }
  }
  if (!e2e) return env;
  return e2eEnv(env);
}
const e2eEnv = (env) => ({ ...env, DB: env.DB_E2E, KEYS_DB: env.DB, FILES: prefixedBucket(env.FILES, 'e2e/'), SCOPE: E2E_SCOPE });

/**
 * Staging only: the database for a call from the Marketing Requests twin over its binding (the RequestsLink entrypoint,
 * which nothing on the internet can reach). Its staging has one database, holding either its demo or its end-to-end
 * tests' data; while it holds the tests' it sends `x-staging-scope: e2e`, and those projects go to the tests' database
 * here (DB_E2E), never the demo. Production (and a twin without DB_E2E) ignores the header.
 */
export function requestsLinkEnv(request, env) {
  if (!isStaging(env) || !env.DB_E2E || env.SCOPE === E2E_SCOPE) return env;
  return request.headers.get('x-staging-scope') === E2E_SCOPE ? e2eEnv(env) : env;
}

// ------------------------------------------------------------------ Marketing Requests' projects (staging only)

/**
 * Remove projects completely, with everything under them (tasks, comments, links, activity...). Staging only: the
 * demo's leftovers from the Requests twin's earlier seeds. Stored files stay (never deleted).
 */
async function purgeProjects(env, ids) {
  if (!isStaging(env)) throw new Error('not staging');
  if (!ids.length) return 0;
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all();
  const cols = {};
  for (const t of tables) cols[t.name] = (await env.DB.prepare(`PRAGMA table_info("${t.name.replace(/"/g, '')}")`).all()).results.map((c) => c.name);
  const has = (t, c) => (cols[t] || []).includes(c);
  for (let i = 0; i < ids.length; i += 40) {
    const chunk = ids.slice(i, i + 40);
    const inList = `(${chunk.map(() => '?').join(',')})`;
    const taskSub = `SELECT id FROM tasks WHERE project_id IN ${inList}`;
    const stmts = [];
    const del = (sql) => stmts.push(env.DB.prepare(sql).bind(...chunk));
    for (const t of Object.keys(cols)) {
      if (has(t, 'comment_id') && cols.comments) del(`DELETE FROM "${t}" WHERE comment_id IN (SELECT id FROM comments WHERE task_id IN (${taskSub}))`);
    }
    for (const t of Object.keys(cols)) {
      if (t === 'tasks') continue;
      if (has(t, 'task_id')) del(`DELETE FROM "${t}" WHERE task_id IN (${taskSub})`);
      if (has(t, 'blocked_by')) del(`DELETE FROM "${t}" WHERE blocked_by IN (${taskSub})`);
    }
    for (const t of Object.keys(cols)) {
      if (t !== 'tasks' && t !== 'projects' && has(t, 'project_id')) del(`DELETE FROM "${t}" WHERE project_id IN ${inList}`);
    }
    del(`DELETE FROM tasks WHERE project_id IN ${inList}`);
    del(`DELETE FROM projects WHERE id IN ${inList}`);
    await env.DB.batch(stmts);
  }
  return ids.length;
}

/** Every project made from a Requests request: { project_id, link_id, name, updated_at }, newest link first. */
async function requestProjects(env) {
  const { results } = await env.DB.prepare(`SELECT p.id AS project_id, COALESCE(l.link_id, p.source_ref) AS link_id, p.name, COALESCE(l.updated_at, p.updated_at) AS updated_at
    FROM projects p LEFT JOIN request_links l ON l.project_id = p.id WHERE p.source = 'requests' ORDER BY COALESCE(l.updated_at, p.updated_at) DESC, p.created_at DESC`).all();
  return results;
}

/**
 * Staging only: a request from the Requests twin with a NEW link id (its demo was seeded again, which makes new
 * requests with new link ids) whose title is already a project here takes that project over: one project per demo
 * request, however often the twin reseeds. The sample's own request project (src/sample.js) is preferred; any other
 * projects of the same title go. Returns the request_links row now under the new link id, or null (make a new project).
 */
export async function reuseDemoProject(env, b) {
  // The demo only: the tests' database is emptied by their own runs, and a test may make two requests of one title.
  if (!isStaging(env) || env.SCOPE === E2E_SCOPE) return null;
  const same = (await requestProjects(env)).filter((r) => r.name === b.title);
  if (!same.length) return null;
  const keep = same.find((r) => r.link_id === SAMPLE_REQUEST.link_id) || same[0];
  const row = await env.DB.prepare('SELECT * FROM request_links WHERE project_id = ?').bind(keep.project_id).first();
  if (!row) return null;
  await purgeProjects(env, same.filter((r) => r !== keep).map((r) => r.project_id));
  const ts = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('UPDATE request_links SET link_id = ?, request_ref = ?, request_url = ?, updated_at = ? WHERE link_id = ?').bind(b.link_id, b.request_ref, b.url, ts, row.link_id),
    env.DB.prepare("UPDATE projects SET source_ref = ?, trashed_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ?").bind(b.link_id, ts, keep.project_id),
  ]);
  return { ...row, link_id: b.link_id, request_ref: b.request_ref, request_url: b.url, updated_at: ts };
}

/**
 * Staging only: remove the projects the Requests twin no longer has. `keep` = the link ids it still has (it sends them
 * after a demo reseed); without it (the owner's button), keep the newest project of each title and drop the tests'
 * ("E2E ..."). The sample's own request project always stays. Returns { kept, removed }.
 */
export async function tidyRequestProjects(env, { keep = null } = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  const all = await requestProjects(env);
  let stay;
  if (Array.isArray(keep)) {
    const k = new Set(keep.map(String));
    stay = all.filter((r) => k.has(r.link_id));
  } else {
    const seen = new Set();
    stay = all.filter((r) => !/^E2E\b/i.test(r.name) && !seen.has(r.name) && seen.add(r.name));
  }
  const ids = new Set(stay.map((r) => r.project_id));
  for (const r of all) if (r.link_id === SAMPLE_REQUEST.link_id) ids.add(r.project_id);
  const removed = await purgeProjects(env, [...new Set(all.map((r) => r.project_id))].filter((id) => !ids.has(id)));
  return { kept: ids.size, removed };
}

const devLocal = (request, env) => !!env.DEV_EMAIL && /^(localhost|127\.0\.0\.1)$/.test(new URL(request.url).hostname);

// ------------------------------------------------------------------ test sign-in

/** The fictional test person signed in on staging, or null (always null in production). */
export async function stagingTestUser(request, env) {
  if (!isStaging(env) || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, TEST_COOKIE);
  if (!token) {
    // No one being acted as: the end-to-end tests' stand-in for a real owner (CI key only), if any.
    const owner = await ownerStandIn(request, env);
    return owner ? { email: owner, name: TEST_PEOPLE.owner.name, test: true } : null;
  }
  const user = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
  if (!user) return peerTestUser(token, env); // the other twins' fictional people (src/integrations/staging-peers.js)
  if (!TEST_EMAILS.includes(user.email)) return null;
  const person = testPerson(user.email);
  return { email: user.email, name: person ? person.name : null, test: true };
}

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

/** A session token for a test person, signed with the staging-only private key (Worker secret STAGING_TEST_PRIVATE_JWK). */
export async function mintTestSession(env, email, { scope = env.SCOPE || null } = {}) {
  if (!isStaging(env) || !env.STAGING_TEST_PRIVATE_JWK || !env.STAGING_TEST_JWK) throw new Error('test sign-in is not set up');
  const pub = JSON.parse(env.STAGING_TEST_JWK);
  const priv = JSON.parse(env.STAGING_TEST_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const person = testPerson(email);
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'ES256', typ: 'JWT', kid: pub.kid });
  const p = enc({ typ: 'session', iss: SESSION_ISSUER, aud: SESSION_AUDIENCE, email, name: person ? person.name : null, staging_test: true, ...(scope ? { scope } : {}),
    iat: now, nbf: now, exp: now + TEST_SESSION_SECONDS });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

/** Is this request carrying a valid (unrevoked) CI key? (Local development with DEV_EMAIL needs none.) */
async function hasCiKey(request, env) {
  if (devLocal(request, env)) return true;
  const key = request.headers.get(KEY_HEADER) || '';
  if (key.length < 32) return false;
  const hash = await sha256Hex(key);
  const keys = env.KEYS_DB || env.DB; // the CI keys live in the demo database, whichever database the request uses
  await stagingTables({ DB: keys });
  const row = await keys.prepare('SELECT hash FROM staging_test_keys WHERE hash = ? AND revoked_at IS NULL').bind(hash).first();
  if (!row) return false;
  await keys.prepare('UPDATE staging_test_keys SET last_used_at = ? WHERE hash = ?').bind(new Date().toISOString(), hash).run();
  return true;
}

const owners = (env) => String(env.OWNER_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
/** An owner signed in with their real Yondr account (never a test session). */
async function realOwner(request, env) {
  const user = await yondrUser(request, env).catch(() => null);
  return user && owners(env).includes(user.email) ? user.email : null;
}

/** The owner of the role bar: a real owner (own account), the tests' stand-in (CI key only), or DEV_EMAIL on localhost. */
async function barOwner(request, env) {
  if (devLocal(request, env)) return String(env.DEV_EMAIL).trim().toLowerCase();
  return (await realOwner(request, env)) || (await ownerStandIn(request, env));
}
const devAs = (request) => { const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)dev_as=([^;]+)/); return m ? decodeURIComponent(m[1]) : null; };

function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  try { return !!origin && new URL(origin).host === url.host; } catch { return false; }
}

// ------------------------------------------------------------------ staging-only tables (never in production)

const tablesReady = new WeakSet();
export async function stagingTables(env) {
  if (tablesReady.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_test_keys (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, kind TEXT,
      to_email TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL, html TEXT)`),
  ]);
  tablesReady.add(env.DB);
}
export function resetStagingCache() { /* per database (WeakSet); nothing to forget */ }

/** Staging: keep the emails in the Outbox instead of sending them. */
export async function captureEmails(env, messages) {
  if (!messages.length) return;
  await stagingTables(env);
  const ts = new Date().toISOString();
  await env.DB.batch(messages.map((m) => env.DB.prepare('INSERT INTO staging_outbox (created_at, kind, to_email, subject, text, html) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ts, m.kind || null, m.to, String(m.subject).slice(0, 300), String(m.text).slice(0, 8000), String(m.html || '').slice(0, 60000))));
}

// ------------------------------------------------------------------ reset

/** Empty every table (not the CI keys) and the bucket, then load the sample workspace. Staging only. */
export async function resetStaging(env, { sample = true } = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  await stagingTables(env);
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'staging_test_keys', 'schema_meta')",
  ).all();
  const seq = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").first();
  // Staging only (checked above): the one place that empties tables and the bucket (scripts/check.mjs allows it here).
  await env.DB.batch([
    ...results.map((t) => env.DB.prepare(`DELETE FROM "${t.name.replace(/"/g, '')}"`)),
    ...(seq ? [env.DB.prepare('DELETE FROM sqlite_sequence')] : []),
  ]);
  let cursor;
  let files = 0;
  do {
    const page = await env.FILES.list({ cursor, limit: 1000 });
    if (page.objects.length) { await env.FILES.delete(page.objects.map((o) => o.key)); files += page.objects.length; }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const out = { people: TEST_EMAILS.length, files_removed: files };
  if (sample) out.sample = await loadSample(env);
  return out;
}

// ------------------------------------------------------------------ pages and endpoints

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PAGE_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const NO_STORE = { 'cache-control': 'no-store, no-transform', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' };

/** Styles for the ribbon and the staging pages (a file, so the strict CSP needs no inline styles). */
export const STAGING_CSS = ROLEBAR_CSS + `.stg-ribbon{position:fixed;z-index:2147483646;left:50%;bottom:10px;transform:translateX(-50%);max-width:calc(100% - 24px);box-sizing:border-box;background:#B3261E;color:#fff;font:700 13px/1.3 Arial,sans-serif;letter-spacing:.04em;padding:7px 14px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);text-align:center;pointer-events:none}
.stg-ribbon a{color:#fff;pointer-events:auto}
@media (max-width:640px){.stg-ribbon{font-size:11px;padding:4px 10px;bottom:6px;letter-spacing:.02em;white-space:nowrap}.stg-ribbon .rb-long{display:none}}
.stg-page{margin:0;background:#FAFBF7;color:#1E1E1E;font:16px/1.5 'Inter Tight',Arial,sans-serif}
.stg-page main{max-width:880px;margin:0 auto;padding:24px 16px 96px}
.stg-page h1{font:500 30px/1.2 Fraunces,Georgia,serif;color:#1C300B;margin:8px 0 12px}
.stg-page h2{font:500 21px/1.3 Fraunces,Georgia,serif;color:#1C300B;margin:28px 0 8px}
.stg-page a{color:#1C300B}
.stg-page .card{background:#fff;border:1px solid #E7ECDF;border-radius:12px;padding:14px 16px;margin:10px 0;overflow-wrap:anywhere}
.stg-page .muted{color:#4F6B35;font-size:14px}
.stg-page button{font:600 15px/1 'Inter Tight',Arial,sans-serif;background:#1C300B;color:#F4F9D1;border:0;border-radius:999px;padding:11px 18px;cursor:pointer}
.stg-page button.alt{background:#DAFF6B;color:#1C300B}
.stg-page button:focus-visible,.stg-page a:focus-visible,.stg-page input:focus-visible{outline:3px solid #1C300B;outline-offset:2px}
.stg-page input{font:inherit;padding:9px 12px;border:1px solid #9DAE7E;border-radius:8px;max-width:100%}
.stg-page pre{white-space:pre-wrap;font:14px/1.5 ui-monospace,Menlo,monospace;margin:8px 0 0}
.stg-page code.key{display:block;padding:12px;background:#F4F9D1;border-radius:8px;font-size:15px;user-select:all;overflow-wrap:anywhere}
.stg-page .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.stg-page form{margin:0}
`;

export const RIBBON = '<div class="stg-ribbon" role="note" aria-label="Staging">STAGING<span class="rb-long"> · test data, not the live Yondr Tasks</span> · <a href="/__staging/outbox">Outbox</a> · <a href="/__staging/">Staging tools</a></div>';

function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Staging · Yondr Tasks</title><link rel="stylesheet" href="/__staging/staging.css"></head>
<body class="stg-page">${RIBBON}<main><p class="muted"><a href="/">← Yondr Tasks (staging)</a> · <a href="/__staging/">Staging tools</a> · <a href="/__staging/outbox">Outbox</a></p>${body}</main></body></html>`,
  { status, headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY' } });
}

/** Add the ribbon (and its stylesheet) to an HTML response. Staging only. */
export async function withRibbon(res) {
  if (res.status !== 200 || !(res.headers.get('content-type') || '').includes('text/html') || !res.body) return res;
  const html = await res.text();
  if (html.includes('class="stg-ribbon"')) return new Response(html, res);
  const out = html.replace(/<title>/i, '<title>[STAGING] ')
    // The feedback widget from the feedback tool's staging twin: nothing from staging reaches the live tool.
    .replace('https://feedback.overyondrdev.com/widget.js', 'https://staging-feedback.overyondrdev.com/widget.js')
    .replace(/<\/head>/i, '<link rel="stylesheet" href="/__staging/staging.css" />\n<script type="module" src="/__staging/rolebar.js"></script>\n</head>')
    .replace(/<body([^>]*)>/i, (m) => m + RIBBON);
  const headers = new Headers(res.headers);
  headers.delete('etag');
  headers.delete('content-length');
  // no-transform: Cloudflare then leaves the page as it is and doesn't add its Web Analytics beacon (a zone setting for
  // overyondrdev.com), which the CSP blocks: one console error on every staging page, nothing measured.
  headers.set('cache-control', 'private, no-cache, no-transform');
  return new Response(out, { status: res.status, headers });
}

const testCookie = (value, maxAge) => `${TEST_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const notFoundText = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

/** Every /__staging/ path. `signedIn` is who is signed in (a test or a real person), or null. A plain 404 in production. */
export async function stagingRoute(request, env, url, signedIn, { runJobs } = {}) {
  if (!isStaging(env)) return notFoundText();
  const path = trimSlashes(url.pathname) || '/';
  const method = request.method;
  if (path === '/__staging/staging.css' && (method === 'GET' || method === 'HEAD')) {
    return new Response(method === 'HEAD' ? null : STAGING_CSS, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' } });
  }
  await stagingTables(env);

  // ---- CI endpoints (CI key in the X-Staging-Key header) and the owner's "Try it as someone else" form.
  if (path === '/__staging/test-login' && method === 'POST') {
    const form = (request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded');
    const b = form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({}));
    const as = String(b.as || '').trim().toLowerCase();
    const allowed = (await hasCiKey(request, env)) || (sameOrigin(request, url) && !!(await realOwner(request, env)));
    if (!allowed) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    // End-to-end tests only (CI key): stand in for a real owner signed in with their own account, for the role bar.
    if (b.as_owner && (await hasCiKey(request, env))) {
      const c = `${OWNER_STAND_IN_COOKIE}=${await mintTestSession(env, TEST_PEOPLE.owner.email)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${TEST_SESSION_SECONDS}`;
      return json({ ok: true, owner: TEST_PEOPLE.owner.email }, 200, { 'set-cookie': c });
    }
    if (!TEST_EMAILS.includes(as)) return json({ error: 'Not a staging test person.', people: TEST_EMAILS }, 400);
    const cookie = testCookie(await mintTestSession(env, as), TEST_SESSION_SECONDS);
    if (form) return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie, 'cache-control': 'no-store' } });
    return json({ ok: true, email: as, expires_in: TEST_SESSION_SECONDS }, 200, { 'set-cookie': cookie });
  }
  if (path === '/__staging/test-logout' && method === 'POST') {
    if (!sameOrigin(request, url) && !(await hasCiKey(request, env))) return json({ error: 'Request blocked.' }, 403);
    return new Response(null, { status: 303, headers: { location: '/__staging/', 'set-cookie': testCookie('', 0), 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/reset' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await request.json().catch(() => ({}));
    return json({ ok: true, ...(await resetStaging(env, { sample: b.sample !== false })) });
  }
  // Remove the Marketing Requests twin's leftover projects from this database (tidyRequestProjects): a CI key (with
  // x-staging-scope: demo for the demo; { keep: [link_id] } optional), or an owner's button on the walkthrough page.
  if (path === '/__staging/requests-tidy' && method === 'POST') {
    const form = (request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded');
    if (form) {
      if (!(await barOwner(request, env)) || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can do this.' }, 403);
      const out = await tidyRequestProjects(env);
      return new Response(null, { status: 303, headers: { location: `/__staging/flows?tidied=${out.removed}`, 'cache-control': 'no-store' } });
    }
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await request.json().catch(() => ({}));
    const keep = Array.isArray(b.keep) ? b.keep.map(String).filter((k) => /^[\w-]{1,60}$/.test(k)) : null;
    return json({ ok: true, ...(await tidyRequestProjects(env, { keep })) });
  }
  if (path === '/__staging/run-jobs' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    return json({ ok: true, ...(runJobs ? await runJobs(env) : {}) });
  }

  // ---- Everything else needs a sign-in (real or test), like the rest of the app.
  if (!signedIn) {
    return method === 'GET' && !path.endsWith('.json')
      ? new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } })
      : json({ error: 'Please sign in.' }, 401);
  }
  // ---- The owner's role bar and walkthrough (src/staging-roles.js).
  if (path === '/__staging/rolebar.js' && method === 'GET') {
    return new Response(ROLEBAR_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
  if (path === '/__staging/roles.json' && method === 'GET') {
    const owner = await barOwner(request, env);
    if (!owner) return json({ owner: false });
    const acting = devLocal(request, env) ? devAs(request) : readCookie(request, TEST_COOKIE) ? signedIn : null;
    return json({ owner: true, me: owner, acting: acting && acting !== owner ? acting : null, roles: Object.entries(ROLE_PEOPLE).map(([id, r]) => ({ id, ...r })) });
  }
  if ((path === '/__staging/act' || path === '/__staging/go') && method === 'POST') {
    const owner = await barOwner(request, env);
    const form = path === '/__staging/go';
    if (!owner || !sameOrigin(request, url) || (!form && request.headers.get('x-yondr-tasks') !== '1')) {
      return json({ error: 'Only an owner, signed in with their own account, can switch roles.' }, 403);
    }
    const b = form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({}));
    const role = String(b.role || '');
    if (role !== 'me' && !ROLE_PEOPLE[role]) return json({ error: 'Unknown role.' }, 400);
    const email = role === 'me' ? owner : ROLE_PEOPLE[role].email;
    const cookie = devLocal(request, env)
      ? (role === 'me' ? 'dev_as=; Path=/; Max-Age=0' : `dev_as=${encodeURIComponent(email)}; Path=/; SameSite=Lax; Max-Age=${TEST_SESSION_SECONDS}`)
      : role === 'me' ? testCookie('', 0) : testCookie(await mintTestSession(env, email), TEST_SESSION_SECONDS);
    if (!form) return json({ ok: true, email }, 200, { 'set-cookie': cookie });
    const to = String(b.to || '/my');
    const safe = to.startsWith('/') && !to.startsWith('//') ? to : '/my';
    return new Response(null, { status: 303, headers: { location: safe, 'set-cookie': cookie, 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/reset-demo' && method === 'POST') {
    if (!(await barOwner(request, env)) || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can reset the demo.' }, 403);
    const out = await resetStaging(env);
    const clear = devLocal(request, env) ? 'dev_as=; Path=/; Max-Age=0' : testCookie('', 0);
    return new Response(null, { status: 303, headers: { location: `/__staging/flows?reset=${out.sample ? out.sample.projects : 0}`, 'set-cookie': clear, 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/flows' && method === 'GET') {
    const owner = await barOwner(request, env);
    if (!owner) return page('Walkthrough', '<h1>Walkthrough</h1><p>Only owners, signed in with their own account, can use the walkthrough.</p>', 403);
    const flows = await walkthrough(env);
    const reset = url.searchParams.get('reset');
    const tidied = url.searchParams.get('tidied');
    const go = (role, label, to, n) => `<li><form method="post" action="/__staging/go"><input type="hidden" name="role" value="${esc(role)}"><input type="hidden" name="to" value="${esc(to)}"><button type="submit" class="step"><span class="n">${n}</span>${esc(label)}</button></form></li>`;
    const ext = (label, to, n) => `<li><a class="step" href="${esc(to)}" target="_blank" rel="noopener"><span class="n">${n}</span>${esc(label)}<span class="ext">${esc(new URL(to).host.split('.')[0])} ↗</span></a></li>`;
    return page('Walkthrough', `<h1>Walkthrough: each role’s flow</h1>
<p>Each step switches you to that role (a fictional person, for 2 hours) and opens the right screen with the demo data. Use the bar at the top of the app to switch at any time, or <strong>Back to me</strong>.</p>
${reset ? `<p class="card" role="status">The demo was reset: the sample workspace with ${esc(reset)} projects is back.</p>` : ''}
${tidied ? `<p class="card" role="status">Tidied: ${esc(tidied)} leftover Marketing Requests projects removed.</p>` : ''}
<div class="stg-flows">${Object.entries(ROLE_PEOPLE).map(([id, r]) => `<section class="card" aria-labelledby="flow-${id}"><h2 id="flow-${id}">${esc(r.label)}</h2><p class="muted">${esc(r.name)}, who ${esc(r.what)}</p><ol>${flows[id].map(([label, to], i) => go(id, label, to, i + 1)).join('')}</ol></section>`).join('')}</div>
<section class="card stg-cross" aria-labelledby="flow-cross"><h2 id="flow-cross">Across the tools: request → project → asset → done</h2>
<p class="muted">With the Marketing Requests and Asset Library staging twins (each has its own role bar; they open in a new tab). The Asset Library reads linked assets as the person, and it knows you, not our fictional people, so the asset steps are as yourself.</p>
<ol>${crossToolFlow().map(([label, to, role], i) => (role ? go(role, label, to.startsWith('/') ? to : '/my', i + 1) : ext(label, to, i + 1))).join('')}</ol></section>
<h2>Start again</h2>
<p>Put everything back where the walkthrough expects it. This empties staging and loads the sample workspace again (a few seconds), and switches you back to yourself.</p>
<form method="post" action="/__staging/reset-demo"><button type="submit" class="alt">Reset the demo</button></form>
<h2>Marketing Requests projects</h2>
<p>Each time the Marketing Requests twin seeds its demo again, its requests come here as the same projects. If older copies are left over, this keeps the newest project of each request and removes the rest and the tests’ (“E2E …”). Your own projects stay.</p>
<form method="post" action="/__staging/requests-tidy"><button type="submit" class="alt">Tidy Marketing Requests projects</button></form>
<form method="post" action="/__staging/go"><input type="hidden" name="role" value="me"><input type="hidden" name="to" value="/my"><p><button type="submit" class="alt">Back to me</button></p></form>`);
  }

  if (path === '/__staging/outbox.json' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, created_at, kind, to_email, subject, text FROM staging_outbox ORDER BY id DESC LIMIT 200').all();
    return json({ items: results });
  }
  if (path === '/__staging/outbox' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, created_at, kind, to_email, subject, text FROM staging_outbox ORDER BY id DESC LIMIT 100').all();
    return page('Outbox', `<h1>Outbox</h1><p>Every email staging would have sent. Nothing here was sent; the newest 100 are shown. Reset empties it.</p>${results.length
      ? results.map((m) => `<div class="card"><div class="muted">${esc(m.created_at.replace('T', ' ').slice(0, 19))} UTC · ${esc(m.kind)} · to ${esc(m.to_email)}</div>
<b>${esc(m.subject)}</b><pre>${esc(m.text)}</pre></div>`).join('')
      : '<p class="card">No emails yet.</p>'}`);
  }

  // ---- Owner tools: CI keys and "Try it as someone else" (a real owner session only, never a test session).
  const owner = await realOwner(request, env);
  if (path === '/__staging/keys' && method === 'POST') {
    if (!owner || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can do this.' }, 403);
    const b = Object.fromEntries(await request.formData());
    if (b.revoke) {
      await env.DB.prepare('UPDATE staging_test_keys SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL').bind(new Date().toISOString(), String(b.revoke)).run();
      return new Response(null, { status: 303, headers: { location: '/__staging/' } });
    }
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = `stgkey_${b64u(raw)}`;
    const label = String(b.label || 'GitHub Actions').slice(0, 80);
    await env.DB.prepare('INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(key), label, owner, new Date().toISOString()).run();
    return page('New CI key', `<h1>Your new CI key</h1>
<p>Copy it now: it is shown <strong>only once</strong> and only its fingerprint is stored. Don't paste it into chat or email.</p>
<code class="key">${esc(key)}</code>
<h2>Add it to GitHub (one time)</h2>
<ol><li>Open <a href="https://github.com/${REPO}/settings/secrets/actions/new" rel="noreferrer" target="_blank">github.com/${REPO} → Settings → Secrets and variables → Actions → New repository secret</a>.</li>
<li>Name: <strong>STAGING_TEST_SESSION_KEY</strong></li><li>Secret: paste the key above, then <strong>Add secret</strong>.</li></ol>
<p>Revoke a key any time on the <a href="/__staging/">staging tools</a> page.</p>`);
  }
  if (path === '/__staging' && method === 'GET') {
    const keys = owner ? (await env.DB.prepare('SELECT hash, label, created_at, last_used_at FROM staging_test_keys WHERE revoked_at IS NULL ORDER BY created_at DESC').all()).results : [];
    const acting = !!(await stagingTestUser(request, env));
    return page('Staging tools', `<h1>Staging: Yondr Tasks</h1>
<p>This is the <strong>staging twin</strong> of Yondr Tasks: the next version of the code, with fictional people and a sample workspace.
Try changes here before they go live. Nothing you do here touches the live app, and no email is sent (it goes to the <a href="/__staging/outbox">Outbox</a>).</p>
<p class="muted">You are signed in as <strong>${esc(signedIn)}</strong>${acting ? ' (a staging test person)' : ''}.</p>
${acting ? `<form method="post" action="/__staging/test-logout"><button type="submit" class="alt">Stop acting as ${esc(signedIn)}</button></form>` : ''}
${owner ? `<h2>Try it as someone else</h2><p>Sign in as one of the fictional test people to see the app as their role (for 2 hours, on staging only).</p>
<div class="row">${Object.values(TEST_PEOPLE).map((p) => `<form method="post" action="/__staging/test-login"><input type="hidden" name="as" value="${esc(p.email)}"><button type="submit">${esc(p.name)} · ${esc(p.ws || 'follows a project')}</button></form>`).join('')}</div>
<h2>CI keys for the end-to-end tests</h2>
<p>The automatic tests sign in as the test people with a CI key, kept as the GitHub secret <strong>STAGING_TEST_SESSION_KEY</strong>.</p>
${keys.map((k) => `<div class="card row"><span><strong>${esc(k.label)}</strong> · created ${esc(k.created_at.slice(0, 10))} · last used ${esc(k.last_used_at ? k.last_used_at.replace('T', ' ').slice(0, 16) : 'never')}</span><form method="post" action="/__staging/keys"><input type="hidden" name="revoke" value="${esc(k.hash)}"><button type="submit" class="alt">Revoke</button></form></div>`).join('')}
<form method="post" action="/__staging/keys" class="row"><label for="label">Label</label><input id="label" name="label" value="GitHub Actions" maxlength="80"><button type="submit">Create a CI key</button></form>`
    : '<p class="muted">Owners signed in with their own account also see the test sign-in and CI key tools here.</p>'}`);
  }
  return json({ error: 'Not found' }, 404);
}
