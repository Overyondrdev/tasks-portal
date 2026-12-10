// The named entrypoint `RequestsLink` (exported from src/index.js). Cloudflare routes the public hostname to the default
// export only; a named entrypoint is reachable ONLY by a Worker that has a service binding to it (Marketing Requests'
// TASKS binding: { service: "yondr-tasks", entrypoint: "RequestsLink" }). That is what makes /link/* safe without a
// token: nothing on the internet can call it.
//   /link/*    Worker-to-Worker calls from Marketing Requests (./requests.js): no person's session is used or read
//   anything else   handed to the normal app (src/index.js) unchanged: sign-in, CSRF and roles apply as for any request
//                  (Marketing Requests reads progress there as the viewer, forwarding their yondr_session)
import worker from '../index.js';
import { HttpError, json } from '../http.js';
import { ensureSchema } from '../schema.js';
import { linkRequest, requestStatus } from './requests.js';

export async function linkRoute(request, env, ctx) {
  const url = new URL(request.url);
  try {
    await ensureSchema(env.DB);
    if (request.method === 'POST' && url.pathname === '/link/requests') {
      const out = await linkRequest(env, ctx, await request.json().catch(() => null));
      const [data, status] = Array.isArray(out) ? out : [out, 200];
      return json(data, status);
    }
    const m = /^\/link\/requests\/([\w-]{1,60})\/status$/.exec(url.pathname);
    if (request.method === 'GET' && m) return json(await requestStatus(env, m[1]));
    return json({ error: 'Not found.' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
    console.error('link failed', url.pathname, e && e.stack);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}

export const RequestsLink = {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname.startsWith('/link/')) return linkRoute(request, env, ctx);
    return worker.fetch(request, env, ctx);
  },
};
