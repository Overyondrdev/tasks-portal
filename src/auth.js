import { appRoleOf } from './access.js';
import { stagingTestUser } from './staging.js';
import { yondrUser } from './yondr-session.js';

// Identity: the Yondr Google sign-in session (yondr_session cookie on .overyondrdev.com, issued by
// auth.overyondrdev.com and verified by ./yondr-session.js). There is no Cloudflare Access fallback.
//
// Local development only: DEV_EMAIL in .dev.vars (git-ignored) signs every request in as that person, and an
// X-Dev-Email header or a dev_as cookie acts as someone else (to test roles). DEV_EMAIL must never be set on the
// deployed Worker; scripts/check.mjs fails if it appears in wrangler.jsonc, and it is only honoured on localhost.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/;

export function isLocal(request) {
  return LOCAL_HOST.test(new URL(request.url).hostname);
}
export const isDevLocal = (request, env) => !!(env && env.DEV_EMAIL) && isLocal(request);

export async function currentUser(request, env) {
  if (isDevLocal(request, env)) {
    const as = request.headers.get('x-dev-email') || readDevCookie(request);
    return { email: String(as || env.DEV_EMAIL).trim().toLowerCase(), name: null, dev: true };
  }
  // Staging only: a fictional test person's session (src/staging.js). Always null in production, which has no STAGING
  // flag and no STAGING_TEST_JWK; the real Yondr session is then the only way in.
  return (await stagingTestUser(request, env)) || yondrUser(request, env);
}
function readDevCookie(request) {
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)dev_as=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Adds the app role (user.app) to a signed-in person. */
export async function withRole(env, user) {
  user.app = await appRoleOf(env, user.email);
  return user;
}
