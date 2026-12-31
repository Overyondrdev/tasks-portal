// Repository checks (run in CI and before deploy): syntax, Wrangler safety rules, additive-only SQL, nothing
// hard-deleted, CSP-clean front end, the people picker and feedback widget, no personal email addresses, no secrets.
// Exits non-zero with a list.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanRepo } from './secret-scan.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const problems = [];
const SKIP = new Set(['node_modules', '.git', '.wrangler', 'test-results', 'playwright-report']);
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(ROOT).map((p) => relative(ROOT, p)).filter((p) => p !== 'src/static.generated.js' && p !== 'package-lock.json' && !p.startsWith('.dev.vars'));

// 1. Syntax (Worker code, scripts, tests and the browser app)
for (const f of files.filter((f) => /\.(m?js)$/.test(f))) {
  try { execFileSync(process.execPath, ['--check', join(ROOT, f)], { stdio: 'pipe' }); }
  catch (e) { problems.push(`${f}: syntax error\n${e.stderr}`); }
}

// 2. Wrangler config
const wr = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
const wrCode = wr.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
if (!/"workers_dev":\s*false/.test(wr)) problems.push('wrangler.jsonc: workers_dev must be false');
if (!/"preview_urls":\s*false/.test(wr)) problems.push('wrangler.jsonc: preview_urls must be false');
if (/DEV_EMAIL/.test(wr)) problems.push('wrangler.jsonc: DEV_EMAIL must never be configured (local .dev.vars only)');
if (/OWNER_EMAILS"\s*:/.test(wr)) problems.push('wrangler.jsonc: OWNER_EMAILS is a secret (wrangler secret put), never a variable');
if (/"pattern":\s*"[^"]*overyondr\.com"/.test(wrCode)) problems.push('wrangler.jsonc: no overyondr.com routes');
for (const m of wrCode.matchAll(/"pattern":\s*"([^"]+)"/g)) {
  if (!/^(staging-)?tasks\.overyondrdev\.com$/.test(m[1])) problems.push(`wrangler.jsonc: unexpected route ${m[1]} (tasks.overyondrdev.com / staging-tasks.overyondrdev.com only)`);
}
if (!/"YONDR_AUTH_PUBLIC_JWK"/.test(wr) || !/"ALLOWED_EMAIL_DOMAINS":\s*"overyondr\.com"/.test(wr)) problems.push('wrangler.jsonc: YONDR_AUTH_PUBLIC_JWK and ALLOWED_EMAIL_DOMAINS="overyondr.com" are required');
if (/"run_worker_first"\s*:\s*false|"assets"\s*:\s*\{/.test(wr)) problems.push('wrangler.jsonc: no Workers static assets (files are bundled so the sign-in check runs first)');

// 3. Session verifier copy (CI also compares it byte-for-byte with the auth Worker's source of truth)
if (!readFileSync(join(ROOT, 'src/yondr-session.js'), 'utf8').includes('Source of truth: overyondr-website-v1/auth/src/session.js'))
  problems.push('src/yondr-session.js: must be an unchanged copy of overyondr-website-v1/auth/src/session.js');

// 4. Additive-only data: no DROP anywhere; DELETE only on link tables. Tasks, projects, comments, attachments, the
//    Inbox, history and audit are never deleted (archive or trash instead); stored files are never deleted.
const DELETE_OK = new Set(['task_tags', 'task_deps', 'task_followers', 'reactions', 'roles', 'workspace_members', 'project_members', 'project_removed']); // project_removed: a link row (an open workflow's removal; src/workflows.js)
const STAGING_ONLY_FILE = 'src/staging.js';
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== STAGING_ONLY_FILE)) {
  readFileSync(join(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    if (/\bDROP\s+(TABLE|VIEW|INDEX|TRIGGER|COLUMN)/i.test(line)) problems.push(`${f}:${i + 1}: DROP is not allowed (schema changes are additive only)`);
    if (/\bALTER\s+TABLE\s+\w+\s+(RENAME|DROP)/i.test(line)) problems.push(`${f}:${i + 1}: renaming/dropping columns is not allowed`);
    for (const m of line.matchAll(/\bDELETE\s+FROM\s+([\w"]+)/gi)) {
      if (!DELETE_OK.has(m[1].replace(/"/g, ''))) problems.push(`${f}:${i + 1}: DELETE FROM ${m[1]} is not allowed (archive or trash instead; allowed: ${[...DELETE_OK].join(', ')})`);
    }
    if (/env\.FILES\.delete\(/.test(line)) problems.push(`${f}:${i + 1}: stored files are never deleted`);
  });
}
// 4b. src/staging.js: the reset (the one place that empties tables and the bucket) checks the STAGING flag first.
{
  const st = readFileSync(join(ROOT, STAGING_ONLY_FILE), 'utf8');
  if (!/export async function resetStaging\([^)]*\) \{\n\s*if \(!isStaging\(env\)\) throw/.test(st)) problems.push(`${STAGING_ONLY_FILE}: resetStaging must start with "if (!isStaging(env)) throw"`);
  if (!/export async function stagingRoute\([^)]*\) \{\n\s*if \(!isStaging\(env\)\) return/.test(st)) problems.push(`${STAGING_ONLY_FILE}: stagingRoute must start with "if (!isStaging(env)) return"`);
}
// 4c. The sample data is only loaded from src/staging.js.
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== STAGING_ONLY_FILE && f !== 'src/sample.js')) {
  if (/from '\.\/sample\.js'/.test(readFileSync(join(ROOT, f), 'utf8'))) problems.push(`${f}: only src/staging.js may load the sample data`);
}

// The UI kit copies (handbook 13 "UI kit") are unchanged copies of overyondr-website-v1 scripts/shared: they escape
// everything themselves, so the innerHTML rule is theirs to keep (CI compares them byte for byte).
const UI_KIT = ['public/yondr-ui.css', 'public/yondr-shell.js', 'public/yondr-avatar.js', 'public/yondr-tour.js', 'public/yondr-tour.css'];
// 5. Browser code: no inline scripts or style attributes (CSP); the people picker and the feedback widget are loaded.
const html = readFileSync(join(ROOT, 'public/index.html'), 'utf8');
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) problems.push('public/index.html: no inline <script> (CSP)');
if (/\sstyle=/i.test(html)) problems.push('public/index.html: no style="" attributes (CSP)');
if (!html.includes('https://auth.overyondrdev.com/people-picker.js')) problems.push('public/index.html: load the shared people picker (docs/PLATFORM.md §8)');
if (!/<script src="https:\/\/feedback\.overyondrdev\.com\/widget\.js" data-project="tasks"/.test(html)) problems.push('public/index.html: embed the feedback widget (data-project="tasks")');
if (!/<link rel="manifest" href="\/manifest\.webmanifest"/.test(html)) problems.push('public/index.html: link the web app manifest');
for (const f of files.filter((f) => f.startsWith('public/') && f.endsWith('.js'))) {
  const t = readFileSync(join(ROOT, f), 'utf8');
  if (/<datalist/i.test(t)) problems.push(`${f}: no <datalist> for people (use the shared picker)`);
  if (/\sstyle="/i.test(t)) problems.push(`${f}: no style="" attributes in rendered markup (CSP); set el.style from code instead`);
  if (/\.innerHTML\s*=(?!=)/.test(t) && f !== 'public/js/core.js' && !UI_KIT.includes(f)) problems.push(`${f}: set markup with render() and the escaping html\`\` template (public/js/core.js), not innerHTML`);
  if (/\beval\(|new Function\(/.test(t)) problems.push(`${f}: no eval / new Function (CSP)`);
}
// 5a. The staging role bar is served by the staging Worker only (/__staging/rolebar.js, src/staging-roles.js), never
// shipped with the app: nothing in public/ may mention it or the staging test cookies.
for (const f of files.filter((f) => f.startsWith('public/'))) {
  if (!/\.(js|html|css|json|webmanifest)$/.test(f) || f === 'public/sw.js') continue;
  const t = readFileSync(join(ROOT, f), 'utf8');
  if (/rolebar|__staging\/(act|go|flows|roles)|yondr_test_(session|owner)/.test(t)) problems.push(`${f}: staging-only role bar code belongs in src/staging-roles.js (served on staging only)`);
}
// 5b. The service worker never caches the API, attachments or staging tools (other people's data).
{
  const sw = readFileSync(join(ROOT, 'public/sw.js'), 'utf8');
  for (const p of ['/api/', '/files/', '/__staging']) if (!sw.includes(`'${p}'`)) problems.push(`public/sw.js: must pass ${p} straight to the network`);
}

// 6. Text-file content rules. This repository may be public: no personal email addresses (tests use fictional people).
const FICTIONAL = new Set(['you@overyondr.com', 'name@overyondr.com', 'someone@overyondr.com',
  // staging and test people (src/test-people.js, test/helpers.js)
  'olive.owner@overyondr.com', 'ari.admin@overyondr.com', 'mira.manager@overyondr.com', 'mo.member@overyondr.com', 'mae.maker@overyondr.com', 'gil.guest@overyondr.com',
  'ada.owner@overyondr.com', 'ben.admin@overyondr.com', 'cy.staff@overyondr.com', 'dee.new@overyondr.com', 'gus.guest@overyondr.com', 'out.sider@overyondr.com',
  // the other staging twins' fictional people (src/integrations/staging-peers.js)
  'alex.owner@overyondr.com', 'lee.lead@overyondr.com', 'dana.designer@overyondr.com', 'casey.copy@overyondr.com', 'morgan.manager@overyondr.com',
  'riley.director@overyondr.com', 'sam.requester@overyondr.com', 'jo.sales@overyondr.com', 'kai.partnerships@overyondr.com',
  'val.viewer@overyondr.com', 'colin.contrib@overyondr.com', 'bea.brand@overyondr.com', 'oscar.owner@overyondr.com', 'lee.libowner@overyondr.com',
  // the UI kit's example (public/yondr-avatar.js, an unchanged copy)
  'sam.rivers@overyondr.com']);
const SQUARESPACE = /(squarespace-cdn\.com|static1\.squarespace\.com|assets\.squarespace\.com|sqspcdn\.com)/;
for (const f of files.filter((f) => /\.(m?js|json|jsonc|md|html|css|sql|yml|yaml|txt|toml|webmanifest)$|^CODEOWNERS$|\/CODEOWNERS$/.test(f))) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const e = m[0].toLowerCase();
    if (e.endsWith('@overyondr.com') && !FICTIONAL.has(e)) problems.push(`${f}: personal email address? ${e} (use a fictional one from scripts/check.mjs)`);
  }
  if (SQUARESPACE.test(text) && f !== 'scripts/check.mjs') problems.push(`${f}: references a Squarespace host`);
}

// 8. The licensed brand fonts (Exposure, Milling; 205TF) are served from R2 by src/yondr-fonts.js, never kept here:
// no 205TF font file anywhere in the repository or public/ (the repository may be public). Both shared copies must be
// unchanged copies of overyondr-website-v1 scripts/shared (CI also compares them byte for byte).
for (const f of files) if (/(milling|205tf|exposure)[^/]*\.(otf|ttf|woff2?|eot)$/i.test(f)) problems.push(`${f}: licensed 205TF font files must never be in the repository (they are served from R2)`);
for (const [f, src] of [['src/yondr-fonts.js', 'fonts.js'], ['public/yondr-type.css', 'yondr-type.css'], ['public/yondr-ui.css', 'yondr-ui.css'], ['public/yondr-shell.js', 'yondr-shell.js'], ['public/yondr-avatar.js', 'yondr-avatar.js'], ['public/yondr-icons.js', 'yondr-icons.js'], ['public/yondr-icons.css', 'yondr-icons.css'], ['public/yondr-tour.js', 'yondr-tour.js'], ['public/yondr-tour.css', 'yondr-tour.css']]) {
  if (!readFileSync(join(ROOT, f), 'utf8').includes(`Source of truth: overyondr-website-v1/scripts/shared/${src}`)) problems.push(`${f}: must be an unchanged copy of overyondr-website-v1/scripts/shared/${src}`);
}

// 7. Secrets in tracked files (API keys, tokens, webhook URLs, private keys): scripts/secret-scan.mjs, also run alone.
problems.push(...scanRepo(ROOT).problems);

// One name, one meaning (25 Dec 2026, platform-wide after two real bugs: a reused CSS class laid the Asset Library's
// comments out side by side, and a second `function approveDialog` in Ops replaced the first so "Approve more spend"
// opened the wrong dialog). (a) A bare CSS class may not get two different `display` values in one stylesheet and
// @media context (scripts/css-conflicts.mjs). (b) A browser script may not declare the same top-level function twice
// (the later one silently replaces the earlier).
{
  const { layoutConflicts } = await import('./css-conflicts.mjs');
  const { readdirSync: rd, readFileSync: rf, statSync: st } = await import('node:fs');
  const { join: jn } = await import('node:path');
  const files = (d) => { const out = []; let names = []; try { names = rd(d); } catch { return out; } for (const n of names) { if (/node_modules|squarespace|vendor|generated/.test(n)) continue; const p = jn(d, n); if (st(p).isDirectory()) out.push(...files(p)); else out.push(p); } return out; };
  for (const f of files('public')) {
    if (f.endsWith('.css')) for (const c of layoutConflicts(rf(f, 'utf8'))) problems.push(`${f}:${c.second.line}: ${c.cls} is already "display: ${c.first.display}" at line ${c.first.line}${c.ctx ? ` (${c.ctx})` : ''}; this makes it "${c.second.display}" everywhere. Give the new component its own class, or scope the rule.`);
    if (/\.m?js$/.test(f)) {
      const seen = new Map();
      rf(f, 'utf8').split('\n').forEach((line, n) => {
        const m = /^( {2})function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
        if (!m) return;
        if (seen.has(m[2])) problems.push(`${f}:${n + 1}: function ${m[2]} is already declared at line ${seen.get(m[2])}; the later one silently replaces it. Rename one.`);
        else seen.set(m[2], n + 1);
      });
    }
  }
}

if (problems.length) {
  console.error(problems.map((p) => '✗ ' + p).join('\n'));
  process.exit(1);
}
console.log(`check: ${files.length} files OK`);
