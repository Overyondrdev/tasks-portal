// The JSON API (/api/*). Every route runs for a signed-in person (src/index.js checks the session and CSRF first);
// roles are checked in the module each route calls (./access.js rules).
import { addComment, editComment, react, trashAttachment, uploadAttachment, REACTIONS } from './comments.js';
import { HttpError, json, notFound, readJson, bad } from './http.js';
import { archive, inboxList, markRead, markUnread, unreadCount } from './inbox.js';
import { fromRequest } from './integrations.js';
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
import { namesFor, touchPerson } from './people.js';
import { newId, nowIso, parseJson, str } from './util.js';
import { todayIn } from '../public/js/dates.js';

const ROUTES = [];
const route = (method, pattern, fn) => ROUTES.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[\\w-]+)')}$`), fn });

// ---- me, prefs
route('GET', 'me', async ({ env, user }) => {
  await touchPerson(env, user);
  const [workspaces, prefs, unread] = await Promise.all([myWorkspaces(env, user), getPrefs(env, user.email), unreadCount(env, user.email)]);
  return { email: user.email, name: user.name || (await namesFor(env, [user.email])).get(user.email), app_role: user.app, workspaces, prefs, unread, reactions: REACTIONS, test: !!user.test, dev: !!user.dev, server_time: nowIso() };
});
route('GET', 'prefs', ({ env, user }) => getPrefs(env, user.email));
route('PUT', 'prefs', async ({ env, user, request }) => ({ prefs: await savePrefs(env, user.email, await readJson(request)) }));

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
route('GET', 'tasks', ({ env, user, url }) => queryTasks(env, user, Object.fromEntries(url.searchParams), url.searchParams.get('today') || todayIn('UTC')));
route('GET', 'tasks/:id', async ({ env, user, p }) => {
  const d = await taskDetail(env, user, p.id);
  // Opening a task reads its Inbox item (and cancels its pending email).
  await markRead(env, user, { task_id: p.id }).catch(() => {});
  const names = await namesFor(env, [...d.comments.map((c) => c.author_email), ...d.activity.map((a) => a.actor), d.task.assignee, d.task.created_by].filter(Boolean));
  return { ...d, names: Object.fromEntries(names) };
});
route('PATCH', 'tasks/:id', async ({ env, ctx, user, p, request }) => updateTask(env, ctx, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/complete', async ({ env, ctx, user, p, request }) => completeTask(env, ctx, user, p.id, (await readJson(request)).done !== false));
route('POST', 'tasks/:id/trash', ({ env, user, p }) => trashTask(env, user, p.id, true));
route('POST', 'tasks/:id/restore', ({ env, user, p }) => trashTask(env, user, p.id, false));
route('POST', 'tasks/:id/followers', async ({ env, ctx, user, p, request }) => setFollowers(env, ctx, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/deps', async ({ env, user, p, request }) => { const b = await readJson(request); return setDependency(env, user, p.id, b.blocked_by, b.on !== false); });
route('POST', 'tasks/:id/checklist', async ({ env, user, p, request }) => [await addChecklistItem(env, user, p.id, await readJson(request)), 201]);
route('PATCH', 'checklist/:id', async ({ env, user, p, request }) => updateChecklistItem(env, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/comments', async ({ env, ctx, user, p, request }) => [await addComment(env, ctx, user, p.id, await readJson(request)), 201]);
route('PATCH', 'comments/:id', async ({ env, user, p, request }) => editComment(env, user, p.id, await readJson(request)));
route('POST', 'comments/:id/reactions', async ({ env, user, p, request }) => react(env, user, p.id, await readJson(request)));
route('POST', 'tasks/:id/attachments', async ({ env, user, p, request }) => [await uploadAttachment(env, user, p.id, request), 201]);
route('POST', 'attachments/:id/trash', ({ env, user, p }) => trashAttachment(env, user, p.id));
route('GET', 'my-tasks', ({ env, user }) => myTasks(env, user));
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
route('GET', 'people/names', async ({ env, url }) => ({ names: Object.fromEntries(await namesFor(env, (url.searchParams.get('emails') || '').split(',').slice(0, 100).map((e) => e.trim().toLowerCase()))) }));

// ---- integrations and Ops
route('POST', 'integrations/requests', async ({ env, ctx, user, request }) => [await fromRequest(env, ctx, user, await readJson(request)), 201]);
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
