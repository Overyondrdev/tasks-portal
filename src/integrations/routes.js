// The integrations' API routes, registered by src/api.js (registerIntegrationRoutes). Every route runs for a signed-in
// person (src/index.js checks the session and CSRF first); permissions are checked in the module each route calls.
import { readJson } from '../http.js';
import { assetThumb, linkAsset, recentAssets, taskAssets } from './assets.js';
import { getIntegrationSettings, projectRequest, putIntegrationSettings, requestProgress } from './requests.js';

export function registerIntegrationRoutes(route) {
  // Settings → Integrations (app owners and admins): where approved requests land.
  route('GET', 'integrations/settings', ({ env, user, request, url }) => getIntegrationSettings(env, user, request, url.searchParams.get('workspace')));
  route('PUT', 'integrations/settings', async ({ env, user, request }) => putIntegrationSettings(env, user, request, await readJson(request)));
  // Marketing Requests reads a request's progress here as the viewer (over its binding, their own session).
  route('GET', 'integrations/requests/:id/progress', ({ env, user, p }) => requestProgress(env, user, p.id));
  route('GET', 'integrations/projects/:id/request', ({ env, user, p }) => projectRequest(env, user, p.id));
  // Asset Library: the picker, thumbnails, and assets linked to tasks (as the person, over the ASSETS binding).
  route('GET', 'integrations/assets', ({ env, request, url }) => recentAssets(env, request, url.searchParams.get('q')));
  route('GET', 'integrations/assets/:id/thumb', ({ env, request, p }) => assetThumb(env, request, p.id));
  route('GET', 'tasks/:id/assets', ({ env, ctx, user, request, p }) => taskAssets(env, ctx, user, request, p.id));
  route('POST', 'tasks/:id/assets', async ({ env, ctx, user, request, p }) => [await linkAsset(env, ctx, user, request, p.id, await readJson(request)), 201]);
}
