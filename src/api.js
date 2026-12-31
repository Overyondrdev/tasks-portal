// The JSON API (/api/*). Every route runs for a signed-in person (src/index.js checks the session and CSRF first);
// roles are checked in the module each route calls (./access.js rules).
import { addComment, editComment, react, trashAttachment, uploadAttachment, REACTIONS } from './comments.js';
import { HttpError, json, notFound, readJson, bad } from './http.js';
import { archive, inboxList, markRead, markUnread, unreadCount } from './inbox.js';
import { fromRequest } from './integrations.js';
import { registerIntegrationRoutes } from './integrations/routes.js';
import { opsRoles } from './ops.js';
import { getPrefs, savePrefs } from './prefs.js';
import {
  createProject, createSection, createWorkspace, myWorkspaces, projectState, saveAsTemplate, setProjectMember, setWorkspaceMember,
  templates, trashList, updateProject, updateSection, updateWorkspace, workspaceDetail,
} from './projects.js';
import {
  addChecklistItem, completeTask, createTask, myTasks, projectChanges, projectData, queryTasks, search, setDependency, setFollowers,
  taskDetail, trashTask, updateChecklistItem, updateTask,
} from './tasks.js';
import { namesFor, rememberPeople, touchPerson } from './people.js';
import { cleanEmails, newId, nowIso, parseJson, str } from './util.js';
import { todayIn } from '../public/js/dates.js';
import { createField, updateField } from './fields.js';
import { removeLink, updateLink, upsertLink } from './links.js';
import { getAutomations, setAutomation } from './automations.js';
import { changeUpdate, draftUpdate, listUpdates, portfolio, postUpdate } from './status.js';
import { bulkEdit, undoBulk } from './bulk.js';
import { calendar, setCapacity, workload } from './planning.js';
import { pushStatus, subscribe, testPush, unsubscribe } from './push.js';
import { aiCatchUp, aiChecklist, aiThread } from './ai.js';
import { feedStatus, newFeed, revokeFeed } from './ical.js';
import { features, getAppSettings, putAppSettings } from './appsettings.js';
import { moveTaskToProject } from './tasks.js';
import { bad as badReq } from './http.js';
import { firstRun } from './firstrun.js';
import { boardData, ensureBoard, placeOnBoard } from './myboard.js';
import { quietly } from './util.js';
import { tourGet, tourSave } from './tour.js';
import { answerAsk, listAsks } from './asks.js';
import { capacityFor, fitCheck, plate } from './fit.js';
import { estimate, pointsFor } from './learn.js';
import { taskAccess } from './access.js';
import { joinable, joinProject, shareCard } from './workflows.js';
import { chainAbove, inMarketing, lines, under } from './lines.js';

const ROUTES = [];
const route = (method, pattern, fn) => ROUTES.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[\\w-]+)')}$`), fn });

// ---- me, prefs
route('GET', 'me', async ({ env, user }) => {
  await touchPerson(env, user);
  await firstRun(env, user);
  // Everyone has their own board from their first visit (one row read once it exists; src/myboard.js).
  const board = await quietly('board', () => ensureBoard(env, user), null);
  const [workspaces, prefs, unread, feats] = await Promise.all([myWorkspaces(env, user), getPrefs(env, user.email), unreadCount(env, user.email), features(env)]);
  return { email: user.email, board_id: board ? board.project_id : null, name: user.name || (await namesFor(env, [user.email])).get(user.email), app_role: user.app, workspaces, prefs, unread, reactions: REACTIONS, test: !!user.test, dev: !!user.dev, features: feats, server_time: nowIso() };
});
route('GET', 'prefs', ({ env, user }) => getPrefs(env, user.email));
// ---- the tour (src/tour.js): which version this person has seen (CSRF is checked before the router)
route('GET', 'tour', async ({ env, user, url }) => { const r = await tourGet(env.DB, user.email, url); return [r.body, r.status]; });
route('POST', 'tour', async ({ env, user, request }) => { const r = await tourSave(env.DB, user.email, await request.json().catch(() => null)); return [r.body, r.status]; });
route('PUT', 'prefs', async ({ env, user, request }) => ({ prefs: await savePrefs(env, user.email, await readJson(request)) }));

// ---- My board: the person's own private board (made on the first visit)
route('GET', 'board', ({ env, user }) => boardData(env, user));
route('PUT', 'board/place', async ({ env, ctx, user, request }) => placeOnBoard(env, ctx, user, await readJson(request)));

// ---- workspaces
route('GET', 'workspaces', async ({ env, user }) => ({ workspaces: await myWorkspaces(env, user) }));
route('POST', 'workspaces', async ({ env, user, request }) => [await createWorkspace(env, user, await readJson(request)), 201]);
route('GET', 'workspaces/:id', ({ env, user, p }) => workspaceDetail(env, user, p.id));
route('PATCH', 'workspaces/:id', async ({ env, user, p, request }) => updateWorkspace(env, user, p.id, await readJson(request)));
route('PUT', 'workspaces/:id/members', async ({ env, user, p, request }) => setWorkspaceMember(env, user, p.id, await readJson(request)));
route('GET', 'workspaces/:id/trash', ({ env, user, p }) => trashList(env, user, p.id));
route('GET', 'templates', ({ env, user, url }) => templates(env, user, url.searchParams.get('workspace')));

// ---- projects
route('POST', 'projects', async ({ env, user, request }) => [await createProject(env, user, await readJson(request)), 201]);
route('GET', 'projects/:id', ({ env, user, p }) => projectData(env, user, p.id));
route('PATCH', 'projects/:id', async ({ env, user, p, request }) => updateProject(env, user, p.id, await readJson(request)));
route('POST', 'projects/:id/(?<action>archive|unarchive|trash|restore)', ({ env, user, p }) => projectState(env, user, p.id, p.action));
route('POST', 'projects/:id/template', async ({ env, user, p, request }) => [await saveAsTemplate(env, user, p.id, await readJson(request)), 201]);
route('PUT', 'projects/:id/members', async ({ env, user, p, request }) => setProjectMember(env, user, p.id, await readJson(request)));
route('GET', 'projects/:id/changes', ({ env, user, p, url }) => projectChanges(env, user, p.id, url.searchParams.get('since')));
route('POST', 'projects/:id/sections', async ({ env, user, p, request }) => [await createSection(env, user, p.id, await readJson(request)), 201]);
route('PATCH', 'sections/:id', async ({ env, user, p, request }) => updateSection(env, user, p.id, await readJson(request)));

// ---- tasks
route('POST', 'tasks', async ({ env, ctx, user, request }) => [await createTask(env, ctx, user, await readJson(request)), 201]);
// Bulk edit and its Undo (before tasks/:id so "bulk" is never read as a task id).
route('POST', 'tasks/bulk', async ({ env, ctx, user, request }) => bulkEdit(env, ctx, user, await readJson(request)));
route('POST', 'bulk/:id/undo', ({ env, ctx, user, p }) => undoBulk(env, ctx, user, p.id));
route('GET', 'tasks', ({ env, user, url }) => queryTasks(env, user, Object.fromEntries(url.searchParams), url.searchParams.get('today') || todayIn('UTC')));
route('GET', 'tasks/:id', async ({ env, user, p }) => {
  const d = await taskDetail(env, user, p.id);
  // Opening a task reads its Inbox item (and cancels its pending email).
  await markRead(env, user, { task_id: p.id }).catch(() => {});
  const names = await namesFor(env, [...d.comments.map((c) => c.author_email), ...d.activity.map((a) => a.actor), d.task.assignee, d.task.created_by, ...d.asks.flatMap((a) => [a.from, a.to])].filter(Boolean));
  return { ...d, names: Object.fromEntries(names) };
});
route('PATCH', 'tasks/:id', async ({ env, ctx, user, p, request }) => updateTask(env, ctx, user, p.id, await readJson(request)));
// Ask, don't assign (src/asks.js) and workflows from My board (src/workflows.js).
route('GET', 'fit', ({ env, user, url }) => fitCheck(env, user, Object.fromEntries(url.searchParams)));
// What similar finished work says a task takes, for a person (src/learn.js): { days, n, basis, own, points } or null.
route('GET', 'estimate', async ({ env, user, url }) => {
  const { task } = await taskAccess(env, user, str(url.searchParams.get('task'), 40), 'view');
  const who = cleanEmails([url.searchParams.get('who') || ''], env)[0] || task.assignee_email || user.email;
  const est = await estimate(env, task, who);
  return { estimate: est ? { ...est, points: pointsFor(est.days, await capacityFor(env)(who)) } : null };
});
// A person's plate (src/fit.js): GET /api/plate?email=&effort=&needed=&task=
route('GET', 'plate', async ({ env, user, url }) => {
  const email = cleanEmails([url.searchParams.get('email') || ''], env)[0];
  if (!email) throw bad('Pick a Yondr colleague.');
  return plate(env, user, email, Object.fromEntries(url.searchParams));
});
route('POST', 'tasks/:id/share', async ({ env, ctx, user, p, request }) => [await shareCard(env, ctx, user, p.id, await readJson(request)), 201]);
route('GET', 'asks', async ({ env, user }) => {
  const r = await listAsks(env, user);
  const names = await namesFor(env, [...r.mine, ...r.sent, ...r.team].flatMap((a) => [a.from, a.to, a.answered_by]).filter(Boolean));
  return { ...r, names: Object.fromEntries(names) };
});
route('POST', 'asks/:id', async ({ env, ctx, user, p, request }) => answerAsk(env, ctx, user, p.id, await readJson(request)));
route('POST', 'projects/:id/join', ({ env, user, p }) => joinProject(env, user, p.id));
route('GET', 'workflows/joinable', ({ env, user }) => joinable(env, user));
// Who I can give work to (the page labels "Assign" or "Ask"): everyone under me, and who's above me.
route('GET', 'lines/me', async ({ env, user }) => {
  const map = await lines(env, user);
  return { under: under(map, user.email), above: chainAbove(map, user.email), marketing: inMarketing(map, user.email), known: map.has(user.email) };
});
route('POST', 'tasks/:id/complete', async ({ env, ctx, user, p, request }) => completeTask(env, ctx, user, p.id, (await readJson(request)).done !== false));
route('POST', 'tasks/:id/trash', ({ env, user, p }) => trashTask(env, user, p.id, true));
route('POST', 'tasks/:id/restore', ({ env, user, p }) => trashTask(env, user, p.id, false));
route('POST', 'tasks/:id/followers', async ({ env, ctx, user, p, request }) => setFollowers(env, ctx, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/deps', async ({ env, user, p, request }) => { const b = await readJson(request); return setDependency(env, user, p.id, b.blocked_by, b.on !== false); });
route('POST', 'tasks/:id/checklist', async ({ env, user, p, request }) => {
  const b = await readJson(request);
  // { items: [...] } adds several at once (an accepted AI checklist); { text } adds one.
  if (Array.isArray(b.items)) {
    const items = b.items.slice(0, 30);
    if (!items.length) throw badReq('Add at least one item.');
    const out = [];
    for (const text of items) out.push(await addChecklistItem(env, user, p.id, { text }));
    return [{ items: out }, 201];
  }
  return [await addChecklistItem(env, user, p.id, b), 201];
});
route('POST', 'tasks/:id/move', async ({ env, ctx, user, p, request }) => { const b = await readJson(request); return moveTaskToProject(env, ctx, user, p.id, b.project_id, { sectionId: b.section_id || null }); });
route('POST', 'tasks/:id/links', async ({ env, user, p, request }) => { const r = await upsertLink(env, user, p.id, await readJson(request)); return [{ link: r.link }, r.created ? 201 : 200]; });
route('PATCH', 'links/:id', async ({ env, user, p, request }) => updateLink(env, user, p.id, await readJson(request)));
route('POST', 'links/:id/remove', ({ env, user, p }) => removeLink(env, user, p.id));
route('PATCH', 'checklist/:id', async ({ env, user, p, request }) => updateChecklistItem(env, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/comments', async ({ env, ctx, user, p, request }) => [await addComment(env, ctx, user, p.id, await readJson(request)), 201]);
route('PATCH', 'comments/:id', async ({ env, user, p, request }) => editComment(env, user, p.id, await readJson(request)));
route('POST', 'comments/:id/reactions', async ({ env, user, p, request }) => react(env, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/attachments', async ({ env, user, p, request }) => [await uploadAttachment(env, user, p.id, request), 201]);
route('POST', 'attachments/:id/trash', ({ env, user, p }) => trashAttachment(env, user, p.id));
route('GET', 'my-tasks', ({ env, user }) => myTasks(env, user));

// ---- custom fields, automations, status updates
route('POST', 'projects/:id/fields', async ({ env, user, p, request }) => [await createField(env, user, p.id, await readJson(request)), 201]);
route('PATCH', 'fields/:id', async ({ env, user, p, request }) => updateField(env, user, p.id, await readJson(request)));
route('GET', 'projects/:id/automations', ({ env, user, p }) => getAutomations(env, user, p.id));
route('PUT', 'projects/:id/automations/:preset', async ({ env, user, p, request }) => setAutomation(env, user, p.id, p.preset, await readJson(request)));
route('GET', 'projects/:id/updates', ({ env, user, p }) => listUpdates(env, user, p.id));
route('POST', 'projects/:id/updates', async ({ env, user, p, request }) => [await postUpdate(env, user, p.id, await readJson(request)), 201]);
route('POST', 'projects/:id/updates/draft', async ({ env, user, p, request }) => { const b = await readJson(request); return draftUpdate(env, user, p.id, typeof b.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.today) ? b.today : todayIn('UTC')); });
route('PATCH', 'updates/:id', async ({ env, user, p, request }) => changeUpdate(env, user, p.id, await readJson(request)));
route('GET', 'portfolio', ({ env, user, url }) => portfolio(env, user, url.searchParams.get('workspace'), url.searchParams.get('today') || todayIn('UTC')));

// ---- across projects: workload and the content calendar
route('GET', 'workload', ({ env, user, url }) => workload(env, user, Object.fromEntries(url.searchParams)));
route('PUT', 'workload/capacity', async ({ env, user, request }) => setCapacity(env, user, await readJson(request)));
route('GET', 'calendar', ({ env, user, url }) => calendar(env, user, Object.fromEntries(url.searchParams)));

// ---- desktop notifications (Web Push), calendar feed, AI help, app settings
route('GET', 'push', ({ env, user }) => pushStatus(env, user));
route('POST', 'push/subscribe', async ({ env, user, request }) => subscribe(env, user, await readJson(request)));
route('POST', 'push/unsubscribe', async ({ env, user, request }) => unsubscribe(env, user, await readJson(request)));
route('POST', 'push/test', ({ env, user }) => testPush(env, user));
route('GET', 'calendar-feed', ({ env, user }) => feedStatus(env, user));
route('POST', 'calendar-feed', ({ env, user }) => newFeed(env, user));
route('POST', 'calendar-feed/revoke', ({ env, user }) => revokeFeed(env, user));
route('POST', 'ai/checklist', async ({ env, user, request }) => aiChecklist(env, user, await readJson(request)));
route('POST', 'ai/thread', async ({ env, user, request }) => aiThread(env, user, await readJson(request)));
route('POST', 'ai/catch-up', async ({ env, user, request }) => aiCatchUp(env, user, await readJson(request)));
route('GET', 'app-settings', ({ env, user }) => getAppSettings(env, user));
route('PUT', 'app-settings', async ({ env, user, request }) => putAppSettings(env, user, await readJson(request)));
route('GET', 'search', ({ env, user, url }) => search(env, user, url.searchParams.get('q')));

// ---- inbox
route('GET', 'inbox', ({ env, user, url }) => inboxList(env, user, { filter: url.searchParams.get('filter') || 'all' }));
route('GET', 'inbox/count', async ({ env, user }) => ({ unread: await unreadCount(env, user.email) }));
route('POST', 'inbox/read', async ({ env, user, request }) => markRead(env, user, await readJson(request)));
route('POST', 'inbox/:id/unread', ({ env, user, p }) => markUnread(env, user, p.id));
route('POST', 'inbox/archive', async ({ env, user, request }) => archive(env, user, await readJson(request)));

// ---- saved filters
route('GET', 'filters', async ({ env, user }) => {
  const { results } = await env.DB.prepare('SELECT id, name, workspace_id, query, created_at FROM saved_filters WHERE email = ? AND archived_at IS NULL ORDER BY created_at').bind(user.email).all();
  return { filters: results.map((f) => ({ ...f, query: parseJson(f.query, {}) })) };
});
route('POST', 'filters', async ({ env, user, request }) => {
  const b = await readJson(request);
  const name = str(b.name, 60);
  if (!name) throw bad('Name the filter.');
  const allowed = ['assignee', 'due', 'priority', 'tag', 'status', 'done', 'text', 'project_id', 'workspace_id'];
  const q = Object.fromEntries(Object.entries(b.query || {}).filter(([k, v]) => allowed.includes(k) && typeof v === 'string' && v).map(([k, v]) => [k, v.slice(0, 100)]));
  const id = newId();
  await env.DB.prepare('INSERT INTO saved_filters (id, email, workspace_id, name, query, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, user.email, q.workspace_id || null, name, JSON.stringify(q), nowIso()).run();
  return [{ id, name, query: q }, 201];
});
route('POST', 'filters/:id/archive', async ({ env, user, p }) => {
  await env.DB.prepare('UPDATE saved_filters SET archived_at = ? WHERE id = ? AND email = ?').bind(nowIso(), p.id, user.email).run();
  return { ok: true };
});

// ---- people: names for addresses the app shows (from the sign-in or the directory picker)
// The directory picker tells us who was picked (name and team, from the Yondr directory): names show as names, and
// the team feeds the workload filter. Only Yondr addresses; never overwrites a sign-in name.
route('POST', 'people/seen', async ({ env, request }) => { const b = await readJson(request); await rememberPeople(env, (Array.isArray(b.people) ? b.people : []).slice(0, 20)); return { ok: true }; });
route('GET', 'people/names', async ({ env, url }) => ({ names: Object.fromEntries(await namesFor(env, (url.searchParams.get('emails') || '').split(',').slice(0, 100).map((e) => e.trim().toLowerCase()))) }));

// ---- integrations and Ops
route('POST', 'integrations/requests', async ({ env, ctx, user, request }) => [await fromRequest(env, ctx, user, await readJson(request)), 201]);
registerIntegrationRoutes(route); // src/integrations/: Marketing Requests and Asset Library
route('GET', 'ops/roles', ({ env, user, request }) => opsRoles(request, env, user));
route('PUT', 'ops/roles', ({ env, user, request }) => opsRoles(request, env, user));

export async function handleApi(request, env, ctx, path, user) {
  const url = new URL(request.url);
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  for (const r of ROUTES) {
    if (r.method !== method) continue;
    const m = path.match(r.re);
    if (!m) continue;
    try {
      const out = await r.fn({ request, env, ctx, user, url, p: m.groups || {} });
      if (out instanceof Response) return out; // e.g. a proxied image (src/integrations/assets.js)
      const [data, status] = Array.isArray(out) ? out : [out, 200];
      return json(data, status);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      throw e;
    }
  }
  if (ROUTES.some((r) => r.re.test(path))) return json({ error: 'Method not allowed' }, 405);
  return json({ error: notFound().message }, 404);
}
