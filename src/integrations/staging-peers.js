// Staging only: the other staging twins' fictional people, signed in with THEIR staging keys (public keys in
// env.staging vars), so the integrations can be tried end to end on staging (README "Integrations"):
//   STAGING_REQUESTS_TEST_JWK  Marketing Requests' twin reads progress as its people (e.g. the requester)
//   STAGING_FEEDBACK_TEST_JWK  the Asset Library's people (whose test sign-in is the feedback twin's), e.g. a designer
//                              who links an asset; their session is then accepted by the library and the feedback twin
// Only on staging (src/staging.js checks STAGING first), only for these lists. Never in production config
// (scripts/staging-rules.mjs).
import { verifySession } from '../yondr-session.js';

export const REQUESTS_PEOPLE = [
  'alex.owner@overyondr.com', 'lee.lead@overyondr.com', 'dana.designer@overyondr.com', 'casey.copy@overyondr.com',
  'morgan.manager@overyondr.com', 'riley.director@overyondr.com', 'sam.requester@overyondr.com', 'jo.sales@overyondr.com',
  'kai.partnerships@overyondr.com',
];
export const LIBRARY_PEOPLE = ['val.viewer@overyondr.com', 'colin.contrib@overyondr.com', 'bea.brand@overyondr.com', 'oscar.owner@overyondr.com', 'lee.libowner@overyondr.com'];

/** A peer twin's fictional person, or null. `token` = the yondr_test_session cookie. */
export async function peerTestUser(token, env) {
  for (const [key, people] of [[env.STAGING_REQUESTS_TEST_JWK, REQUESTS_PEOPLE], [env.STAGING_FEEDBACK_TEST_JWK, LIBRARY_PEOPLE]]) {
    if (!key) continue;
    const u = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: key, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
    if (u && people.includes(u.email)) return { email: u.email, name: null, test: true, peer: true };
  }
  return null;
}
