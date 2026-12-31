// Test doubles: D1 over node:sqlite (in memory), an R2 bucket, and signed Yondr sessions. People are fictional
// (scripts/check.mjs).
import { DatabaseSync } from 'node:sqlite';
import { resetJobsCache } from '../src/jobs.js';
import { forgetLines } from '../src/lines.js';
import { resetSchemaCache } from '../src/schema.js';
import { resetStagingCache } from '../src/staging.js';
import worker from '../src/index.js';

export { worker };

export function fakeD1(sqlite = new DatabaseSync(':memory:')) {
  const plain = (r) => (r == null ? null : { ...r });
  class Stmt {
    constructor(sql, args = []) { this.sql = sql; this.args = args; }
    bind(...args) { return new Stmt(this.sql, args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : a))); }
    async first() { return plain(sqlite.prepare(this.sql).get(...this.args)); }
    async all() { return { results: sqlite.prepare(this.sql).all(...this.args).map(plain), success: true }; }
    async run() { const r = sqlite.prepare(this.sql).run(...this.args); return { success: true, meta: { changes: Number(r.changes) } }; }
  }
  return {
    sqlite,
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) {
          const st = sqlite.prepare(s.sql);
          out.push(/^\s*(SELECT|PRAGMA|WITH)/i.test(s.sql) ? { results: st.all(...s.args).map(plain) } : (st.run(...s.args), { results: [] }));
        }
        sqlite.exec('COMMIT');
        return out;
      } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
}

export function fakeR2() {
  const m = new Map();
  return {
    map: m,
    async put(key, value, opts = {}) { const bytes = value instanceof Uint8Array ? value : new Uint8Array(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer()); m.set(key, { bytes, opts }); return { key }; },
    async get(key) { const o = m.get(key); return o ? { size: o.bytes.byteLength, body: new Response(o.bytes).body, httpMetadata: o.opts.httpMetadata || {} } : null; },
    async delete(keys) { for (const k of [].concat(keys)) m.delete(k); }, // only the staging reset deletes (scripts/check.mjs)
    async list({ prefix = '' } = {}) { return { objects: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; },
  };
}

// Fictional people (scripts/check.mjs FICTIONAL).
export const OWNER = 'ada.owner@overyondr.com';   // app owner (OWNER_EMAILS)
export const ADMIN = 'ben.admin@overyondr.com';
export const STAFF = 'cy.staff@overyondr.com';
export const NEWBIE = 'dee.new@overyondr.com';
export const GUEST = 'gus.guest@overyondr.com';
export const OUTSIDER = 'out.sider@overyondr.com';

const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
export const PUBLIC_JWK = JSON.stringify({ ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' });
const b64u = (b) => Buffer.from(b).toString('base64url');
export async function session(email, { exp = Date.now() / 1000 + 3600, name = 'Test Person' } = {}) {
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: 'https://auth.overyondrdev.com', aud: 'overyondrdev.com', exp, email, name }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

/**
 * The reporting lines Marketing Requests' /api/team would give (src/lines.js): a chain OWNER > ADMIN > STAFF > NEWBIE >
 * GUEST, so giving work down the chain is an assignment and anything else is a request. Pass `lines` to change it.
 */
export const LINES = [
  { email: OWNER, name: 'Ada Owner', manager: null, department: 'Marketing', marketing: 'Brand Marketing lead' },
  { email: ADMIN, name: 'Ben Admin', manager: OWNER, department: 'Marketing', marketing: 'Brand Marketing' },
  { email: STAFF, name: 'Cy Staff', manager: ADMIN, department: 'Marketing', marketing: 'Brand Marketing' },
  { email: NEWBIE, name: 'Dee New', manager: STAFF, department: 'Marketing', marketing: null },
  { email: GUEST, name: 'Gus Guest', manager: NEWBIE, department: 'Sales', marketing: null },
  { email: OUTSIDER, name: 'Out Sider', manager: null, department: 'Finance', marketing: null },
];
export function fakeRequests(people = LINES) {
  return {
    calls: 0,
    async fetch(req) {
      this.calls++;
      const url = new URL(req.url);
      if (url.pathname === '/api/team' && /yondr_session=/.test(req.headers.get('cookie') || '')) return new Response(JSON.stringify({ people }), { headers: { 'content-type': 'application/json' } });
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    },
  };
}

export async function makeEnv(extra = {}) {
  resetSchemaCache(); resetStagingCache(); resetJobsCache(); forgetLines();
  const { lines = LINES, ...rest } = extra;
  return { DB: fakeD1(), FILES: fakeR2(), YONDR_AUTH_PUBLIC_JWK: PUBLIC_JWK, ALLOWED_EMAIL_DOMAINS: 'overyondr.com', OWNER_EMAILS: OWNER, REQUESTS: fakeRequests(lines), ...rest };
}

export const BASE = 'https://tasks.overyondrdev.com';
/** One request through the Worker as a signed-in person (CSRF header and Origin on changes). */
export async function call(env, path, { method = 'GET', as = STAFF, body, raw, csrf = true, headers = {}, base = BASE } = {}) {
  const h = { ...headers };
  if (as) h.cookie = `other=1; yondr_session=${await session(as)}`;
  if (method !== 'GET' && method !== 'HEAD') { h.origin = h.origin || base; if (csrf) h['x-yondr-tasks'] = '1'; }
  if (body !== undefined) h['content-type'] = 'application/json';
  const pending = [];
  const res = await worker.fetch(new Request(base + path, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' }), env, { waitUntil: (p) => pending.push(p) });
  while (pending.length) await Promise.all(pending.splice(0));
  const type = res.headers.get('content-type') || '';
  const isJson = type.includes('json');
  return { res, status: res.status, data: isJson ? await res.json() : null, text: isJson ? null : await res.text() };
}

/** A workspace owned by OWNER with STAFF and ADMIN as members (and GUEST as a guest), and one project. */
export async function world(env) {
  const ws = (await call(env, '/api/workspaces', { method: 'POST', as: OWNER, body: { name: 'Marketing' } })).data;
  for (const [email, role] of [[STAFF, 'member'], [ADMIN, 'admin'], [GUEST, 'guest']]) {
    const r = await call(env, `/api/workspaces/${ws.id}/members`, { method: 'PUT', as: OWNER, body: { email, role } });
    if (r.status !== 200) throw new Error(JSON.stringify(r.data));
  }
  const p = (await call(env, '/api/projects', { method: 'POST', as: OWNER, body: { workspace_id: ws.id, name: 'Launch' } })).data;
  return { ws: ws.id, project: p.id };
}

export async function task(env, as, body) {
  const r = await call(env, '/api/tasks', { method: 'POST', as, body });
  if (r.status !== 201) throw new Error(JSON.stringify(r.data));
  return r.data;
}
