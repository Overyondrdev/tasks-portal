// yondr-tasks: Yondr Tasks, the marketing team's task manager, on https://tasks.overyondrdev.com.
//   /, /my, /inbox, /p/*, /t/*, ...  the app (one page, app.js); every path needs the Yondr sign-in
//   /api/*               the JSON API (./api.js; CSRF rule in ./http.js; roles in ./access.js)
//   /files/<id>          task attachments, for people who can see the task (./comments.js)
//   GET /api/ops/health  Yondr Ops' deep check, with the X-Ops-Token header (no session, no personal data)
//   POST /slack/*        Slack's slash command and message shortcut, signed by Slack (off until connected; ./slack.js)
//   GET /cal/<secret>.ics  a person's private calendar feed (the secret is the key; off until an owner turns it on)
//   /email/unsubscribe?t=…  one-click unsubscribe from an optional email kind (RFC 8058): POST with a signed token
//                        turns mentions or the summary off for that person; GET opens Email settings (./emailrule.js)
//   /robots.txt, /brand/*, /icons/*, /manifest.webmanifest, /sw.js
//                        public static files (fonts, logos, app icons, the install manifest and the service worker,
//                        which browsers fetch without the session; none holds data)
//   /__staging/*         the staging twin's tools (src/staging.js); a plain 404 in production
// Static files are bundled into the script (src/static.generated.js, from public/), so the sign-in check runs first.
// Cron (production only): background jobs every 15 minutes (./jobs.js); API requests also run them as a backstop.
import { handleApi } from './api.js';
import { currentUser, withRole } from './auth.js';
import { lines } from './lines.js';
import { quietly } from './util.js';
import { serveAttachment } from './comments.js';
import { COMMON, csrfProblem, etagMatches, HttpError, json } from './http.js';
import { maybeRunJobs, runJobs } from './jobs.js';
import { opsHealth } from './ops.js';
import { ensureSchema, ensureSchemaSoft } from './schema.js';
import { isStaging, scopedEnv, stagingRoute, withRibbon } from './staging.js';
import { FILES } from './static.generated.js';
import { retry } from './util.js';
import { loginUrl } from './yondr-session.js';
import { serveFont } from './yondr-fonts.js';
import { slackCommand, slackInteractivity, slackOn } from './slack.js';
import { serveFeed } from './ical.js';
import { unsubscribeRoute } from './emailrule.js';
// Marketing Requests' binding-only entrypoint (src/integrations/entrypoint.js): not reachable from the internet.
export { RequestsLink } from './integrations/entrypoint.js';
// The Yondr home's hub API (src/hub.js) lives on the binding-only entrypoint `Hub`: only a Worker with a service binding
// { entrypoint: "Hub" } reaches it; on the public host /api/hub/* is a plain 404.
export { Hub } from './hub.js';
import { HUB_PREFIX } from './hub.js';

const PUBLIC_FILE = /^\/(robots\.txt|brand\/[\w./-]+|icons\/[\w.-]+|manifest\.webmanifest|sw\.js)$/;
// auth.overyondrdev.com: the shared people picker (script) and the directory it reads (/api/people, with credentials).
const PEOPLE = 'https://auth.overyondrdev.com';
// Google profile photos for the avatars (yondr-avatar.js; handbook 13 "UI kit"): images only, never scripts.
const PHOTOS = 'https://lh3.googleusercontent.com';
// feedback.overyondrdev.com: the Yondr feedback widget (script, its API, screenshots and fonts). The widget styles its
// Shadow DOM with <style> elements, hence 'unsafe-inline' for styles only; this app's own markup has no inline styles
// or scripts (scripts/check.mjs), and scripts stay limited to this site, the picker and the widget.
const FEEDBACK = 'https://feedback.overyondrdev.com';
const STAGING_FEEDBACK = 'https://staging-feedback.overyondrdev.com';
export function csp(staging = false) {
  const fb = staging ? STAGING_FEEDBACK : FEEDBACK;
  return `default-src 'none'; script-src 'self' ${PEOPLE} ${fb}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${fb} ${PHOTOS}; ` +
    `font-src 'self' ${fb}; connect-src 'self' ${PEOPLE} ${fb}; media-src 'self' blob:; manifest-src 'self'; worker-src 'self'; ` +
    `base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}
const APP_FILE = /^\/(app\.(js|css)|yondr-(type|ui|icons|tour)\.css|yondr-(shell|avatar|icons|tour)\.js|js\/[a-z-]+\.js)$/;

function cacheControl(path, versioned) {
  if (path.startsWith('/brand/') || path.startsWith('/icons/')) return 'public, max-age=2592000';
  if (path === '/index.html' || path === '/sw.js' || path === '/manifest.webmanifest') return 'no-cache';
  if (APP_FILE.test(path)) return versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache';
  return 'public, max-age=86400';
}

const bytesCache = new Map();
function fileBody(path, f) {
  if (f.text != null) return f.text;
  if (!bytesCache.has(path)) bytesCache.set(path, Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)));
  return bytesCache.get(path);
}
function serveStatic(request, path, env = {}) {
  const f = FILES[path];
  if (!f) return notFound();
  const headers = { ...COMMON, 'content-type': f.type, 'cache-control': cacheControl(path, new URL(request.url).searchParams.has('v')), etag: f.etag };
  if (path.endsWith('.html')) { headers['content-security-policy'] = csp(isStaging(env)); headers['x-frame-options'] = 'DENY'; }
  // The service worker controls the whole site.
  if (path === '/sw.js') headers['service-worker-allowed'] = '/';
  if (etagMatches(request.headers.get('if-none-match'), f.etag)) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : fileBody(path, f), { headers });
}
function notFound() {
  return new Response('Not found', { status: 404, headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
// App routes (client-side): anything without a file extension outside /api and /files.
const APP_ROUTE = /^\/(?:[a-z0-9-]+(?:\/[\w%.-]*)*)?$/i;

export default {
  async fetch(request, baseEnv, ctx) {
    const url = new URL(request.url);
    // Plain http (someone typed the address without https): straight to https first. Otherwise the sign-in's return
    // address would be http://…, which yondr-auth refuses, and people would land on the Dev Portal instead of here.
    if (url.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) {
      url.protocol = 'https:';
      return new Response(null, { status: 301, headers: { location: url.toString(), 'cache-control': 'no-store' } });
    }
    // Staging only: the end-to-end tests work in their own database, never the demo (src/staging.js scopedEnv).
    const env = isStaging(baseEnv) ? await scopedEnv(request, baseEnv) : baseEnv;
    const path = url.pathname;
    const method = request.method;
    const isApi = path.startsWith('/api/');
    try {
      if ((method === 'GET' || method === 'HEAD') && PUBLIC_FILE.test(path)) return serveStatic(request, path, env);
      if (path.startsWith(HUB_PREFIX)) return notFound();

      // Server-to-server, no personal data: Yondr Ops' deep check with a shared token.
      if (method === 'GET' && path === '/api/ops/health') return await opsHealth(request, env);

      // Slack (off until connected; src/slack.js): requests signed with the Slack signing secret, no session.
      if (path === '/slack/commands' || path === '/slack/interactivity') {
        await ensureSchemaSoft(env.DB);
        if (method !== 'POST' || !(await slackOn(env))) return notFound();
        return path === '/slack/commands' ? await slackCommand(request, env, ctx) : await slackInteractivity(request, env, ctx);
      }
      // A person's private calendar feed (src/ical.js): the long secret in the link is the key; calendar apps can't sign in.
      const feed = path.match(/^\/cal\/([A-Za-z0-9_-]{40,64})\.ics$/);
      if (feed && (method === 'GET' || method === 'HEAD')) { await ensureSchemaSoft(env.DB); return await serveFeed(env, feed[1]); }

      // One-click unsubscribe from mention emails or the everything-else roundup (src/emailrule.js): mail apps post without a
      // session, so the signed token is the key, and it can only turn an optional email off.
      if (path === '/email/unsubscribe') { await ensureSchemaSoft(env.DB); return await unsubscribeRoute(request, env, url); }

      const user = await currentUser(request, env).catch(() => null);

      if (path === '/__staging' || path.startsWith('/__staging/')) {
        if (isStaging(env)) await ensureSchema(env.DB);
        return await stagingRoute(request, env, url, user ? user.email : null, { runJobs: (e) => runJobs(e, ctx) });
      }

      if (!user) {
        if (!isApi && (method === 'GET' || method === 'HEAD')) return new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } });
        return json({ error: 'Please sign in with your Yondr Google account.', login: 'https://auth.overyondrdev.com/login' }, 401);
      }

      if (isApi || path.startsWith('/files/')) {
        await ensureSchemaSoft(env.DB);
        await withRole(env, user);
        // The person's own session, so a call to Marketing Requests can ask as them (src/lines.js). Never serialised.
        Object.defineProperty(user, 'cookie', { value: request.headers.get('cookie') || '', enumerable: false });
        // Keep the reporting lines fresh from people's own visits, so automations (no session of their own) have them.
        if (isApi) ctx.waitUntil(quietly('refresh lines', () => lines(env, user)));
      }
      if (isApi) maybeRunJobs(env, ctx);
      const read = method === 'GET' || method === 'HEAD';
      const once = (fn) => (read ? retry(fn, { label: `${method} ${path}` }) : fn());
      if (isApi) {
        const problem = csrfProblem(request, env);
        if (problem) return json({ error: problem }, 403);
        return await once(() => handleApi(request, env, ctx, path.slice('/api/'.length), user));
      }
      if (method !== 'GET' && method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
      const file = path.match(/^\/files\/([\w-]{6,40})$/);
      if (file) {
        try { return await once(() => serveAttachment(env, user, file[1], request)); } catch (e) {
          if (e instanceof HttpError) return new Response(e.message, { status: e.status, headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
          throw e;
        }
      }
      // The brand fonts: only here, after the sign-in; never public, never a download (handbook 13 "Brand type").
      if (path.startsWith('/fonts/')) return (await serveFont(request, env, { signedIn: !!user })) || notFound();
      if (APP_FILE.test(path)) return serveStatic(request, path, env);
      if (path === '/index.html' || APP_ROUTE.test(path)) {
        const page = serveStatic(request, '/index.html', env);
        return isStaging(env) ? await withRibbon(page) : page;
      }
      return notFound();
    } catch (e) {
      console.error('request failed', method, path, e && e.stack);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },

  // Production cron (wrangler.jsonc triggers): due alerts, pending emails, digests.
  async scheduled(event, env, ctx) {
    await ensureSchema(env.DB);
    ctx.waitUntil(runJobs(env, ctx));
  },
};
