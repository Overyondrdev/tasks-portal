// Integration seam: an approved request in Marketing Requests (requests.overyondrdev.com) becomes a project here.
// Designed now, NOT wired yet (docs/SPEC.md "Marketing Requests → project"). When it is wired, the requests Worker calls
//   POST /api/integrations/requests
// over a service binding, as the person who approved the request (their own yondr_session; ./http.js accepts the
// requests site's Origin on this one path), with:
//   { request_ref, title, summary?, url?, requester?, assignee?, due_date?, type_id?, workspace_id? }
// It is idempotent: the same request_ref always answers with the same project (created: false the second time), so a
// retried call never makes two. The project is made in workspace_id, or the workspace an owner chose in Settings
// (setting requests_workspace_id), from the template chosen for the request type (setting requests_templates, JSON
// { "<type_id>": "<template id>" }; default: the Campaign launch template). The approver needs the right to create
// projects there; the requester is added as a Viewer, the assignee as a Member, and one task, "Deliver: <title>",
// holds the brief, the link back and the due date.
import { createProject, setProjectMember } from './projects.js';
import { createTask } from './tasks.js';
import { bad } from './http.js';
import { builtIn } from './templates.js';
import { cleanEmails, parseJson, str } from './util.js';
import { isIsoDate } from '../public/js/dates.js';

async function setting(env, key) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row ? row.value : null;
}

export async function fromRequest(env, ctx, user, b) {
  const ref = str(b.request_ref, 60);
  if (!/^[\w-]{1,60}$/.test(ref)) throw bad('request_ref is required.');
  const existing = await env.DB.prepare("SELECT id FROM projects WHERE source = 'requests' AND source_ref = ?").bind(ref).first();
  if (existing) return { project_id: existing.id, created: false, url: `/p/${existing.id}` };
  const title = str(b.title, 120);
  if (!title) throw bad('title is required.');
  const workspaceId = str(b.workspace_id, 40) || (await setting(env, 'requests_workspace_id'));
  if (!workspaceId) throw bad('No workspace is set for Marketing Requests yet (Settings → Integrations).');
  const map = parseJson(await setting(env, 'requests_templates'), {});
  const tplId = (b.type_id && map[b.type_id]) || 'campaign';
  const due = isIsoDate(b.due_date) ? b.due_date : null;
  const url = typeof b.url === 'string' && /^https:\/\/[\w.-]+\.overyondrdev\.com\//.test(b.url) ? b.url : null;
  const { id } = await createProject(env, user, {
    workspace_id: workspaceId, name: title, template: builtIn(tplId) ? tplId : null, description: str(b.summary, 4000),
    source: 'requests', source_ref: ref,
  });
  const [requester] = cleanEmails(b.requester || [], env);
  const [assignee] = cleanEmails(b.assignee || [], env);
  if (requester && requester !== user.email) await setProjectMember(env, user, id, { email: requester, role: 'viewer' });
  if (assignee && assignee !== user.email) await setProjectMember(env, user, id, { email: assignee, role: 'member' });
  await createTask(env, ctx, user, {
    project_id: id, title: `Deliver: ${title}`.slice(0, 300), position: 'top', assignee: assignee || null, due_date: due, priority: 'high',
    description: [str(b.summary, 4000), url ? `Request: ${url}` : ''].filter(Boolean).join('\n\n'),
  });
  return { project_id: id, created: true, url: `/p/${id}` };
}
