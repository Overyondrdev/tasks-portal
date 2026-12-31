// Marketing Requests → Yondr Tasks (docs/LINKED-TOOLS.md; README "Integrations").
//
// When a request is approved in Marketing Requests (requests.overyondrdev.com), its Worker calls this Worker over a
// service binding to the named entrypoint `RequestsLink` (./entrypoint.js), which ONLY a service binding can reach:
//   POST /link/requests                  make the request's project (or update it: same link_id, same project)
//   GET  /link/requests/<link_id>/status { complete, percent } for "ready to deliver" (no titles, no people)
//   POST /link/requests/<link_id>/state  the request's own state changed there: delivered, cancelled or reopened
//                                        (setRequestState: completes Deliver, archives a cancelled request's project)
// and, as the person viewing the request (their own yondr_session, through the same binding to the normal app):
//   GET  /api/integrations/requests/<link_id>/progress   status, % done, next due date; 404 if they can't see it here
//
// Who acts: creation is Worker to Worker, not the approver's own session. The approver is usually the requester's
// manager and has no place in the marketing workspace here, and Requests retries later (cron, page views) when nobody's
// session is at hand. Instead, the owners and admins of Yondr Tasks decide where requests land (Settings → Integrations:
// the workspace, and a template per request type); the project is created there on the approver's behalf
// (created_by = the approver, who becomes a Viewer; activity shows them).
//
// Idempotent on link_id (Requests makes one random id per request): projects.source = 'requests', source_ref = link_id
// (unique index), plus request_links. A retry or a re-send answers with the same project, never a second one.
import { projectAccess } from '../access.js';
import { bad, forbidden, HttpError, notFound } from '../http.js';
import { createProject, myWorkspaces, setProjectMember, templates as listTemplates } from '../projects.js';
import { fillEstimate } from '../learn.js';
import { capacityFor } from '../fit.js';
import { setAutomation } from '../automations.js';
import { addSection, createTask, logActivity, updateTask } from '../tasks.js';
import { notifyProject } from '../inbox.js';
import { builtIn } from '../templates.js';
import { audit, cleanEmails, nowIso, parseJson, quietly, str } from '../util.js';
import { isIsoDate } from '../../public/js/dates.js';
import { upsertLink } from '../links.js';
import { rememberAsset } from './assets.js';
import { reuseDemoProject } from '../staging.js';

const LINK_RE = /^[\w-]{8,60}$/;
const REF_RE = /^[\w.:-]{1,40}$/;
const URL_RE = /^https:\/\/([\w-]+\.)*overyondrdev\.com\/[^\s"'<>]*$/;
export const DEFAULT_TEMPLATE = 'campaign';

export async function getSetting(env, key) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row ? row.value : null;
}
async function putSetting(env, user, key, value) {
  await env.DB.prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).bind(key, value, user.email, nowIso()).run();
}
const appUrl = (env, path) => `${String(env.APP_URL || 'https://tasks.overyondrdev.com').replace(/\/+$/, '')}${path}`;

/** The project's people, as the integration acts: an app-owner-level actor recorded as the approver. */
function actorFor(email) {
  return { email, name: null, app: 'owner', integration: 'requests' };
}

/** Clean what Requests sent. Pure. */
export function cleanRequest(b, env = {}) {
  if (!b || typeof b !== 'object') throw bad('Send a JSON object.');
  const link = str(b.link_id, 60);
  if (!LINK_RE.test(link)) throw bad('link_id is required.');
  const ref = str(b.request_ref, 40);
  if (!REF_RE.test(ref)) throw bad('request_ref is required.');
  const title = str(b.title, 120);
  if (!title) throw bad('title is required.');
  const [approver] = cleanEmails(b.approver || [], env);
  if (!approver) throw bad('approver is required.');
  const lines = (v, max) => (Array.isArray(v) ? v : []).slice(0, max);
  return {
    link_id: link, request_ref: ref, title,
    url: typeof b.url === 'string' && URL_RE.test(b.url) ? b.url.slice(0, 500) : null,
    type_id: /^[\w-]{1,40}$/.test(String(b.type_id || '')) ? b.type_id : null,
    type_name: str(b.type_name, 80) || null,
    due_date: isIsoDate(b.due_date) ? b.due_date : null,
    requester: cleanEmails(b.requester || [], env)[0] || null,
    approver,
    assignees: cleanEmails(lines(b.assignees, 10), env),
    brief: lines(b.brief, 60).map((l) => ({ label: str(l && l.label, 200), value: str(l && l.value, 4000) })).filter((l) => l.label && l.value),
    files: lines(b.files, 50).map((f) => {
      const url = typeof (f && f.url) === 'string' && URL_RE.test(f.url) ? f.url.slice(0, 500) : null;
      const asset = f && f.kind === 'library' && /^[a-z0-9]{1,40}$/.test(String(f.asset_id || '')) ? f.asset_id : null;
      return url ? { kind: asset ? 'library' : 'file', name: str(f.name, 200) || 'File', url, ...(asset ? { asset_id: asset } : {}) } : null;
    }).filter(Boolean),
    steps: cleanSteps(b.steps, env),
    // The lead of the team that owns the request type: they manage the project (owner, 31 Dec 2026).
    type_owner: cleanEmails(b.type_owner ? [b.type_owner] : [], env)[0] || null,
  };
}

const STEP_TEAMS = { P: 'Product Marketing', G: 'Growth Marketing', B: 'Brand Marketing', Q: 'Requester', X: 'Outside marketing', L: 'Marketing lead' };
/**
 * The marketing task framework's steps (Marketing Requests public/js/shared/flows.js, planned by its schedule.js):
 * [{ key, team, title, detail?, assignee?, start_date?, due_date?, after?, escalate_to? }], in order. Pure.
 */
export function cleanSteps(v, env = {}) {
  return (Array.isArray(v) ? v : []).slice(0, 30).map((x) => {
    if (!x || typeof x !== 'object') return null;
    const title = str(x.title, 200);
    const team = Object.prototype.hasOwnProperty.call(STEP_TEAMS, x.team) ? x.team : null;
    if (!title || !team) return null;
    return {
      key: /^[a-z_]{1,40}$/.test(String(x.key || '')) ? x.key : null,
      team, title, detail: str(x.detail, 500) || '',
      assignee: cleanEmails(x.assignee ? [x.assignee] : [], env)[0] || null,
      start_date: isIsoDate(x.start_date) ? x.start_date : null,
      due_date: isIsoDate(x.due_date) ? x.due_date : null,
      after: !!x.after,
      escalate_to: cleanEmails(x.escalate_to ? [x.escalate_to] : [], env)[0] || null,
    };
  }).filter(Boolean);
}

/** The template for a request type: the owners' choice, the '*' default, else Campaign launch. */
export function templateFor(map, typeId) {
  return (typeId && map && map[typeId]) || (map && map['*']) || DEFAULT_TEMPLATE;
}

async function addPerson(env, actor, projectId, email, role) {
  if (!email) return;
  const cur = await env.DB.prepare('SELECT role FROM project_members WHERE project_id = ? AND email = ?').bind(projectId, email).first();
  const rank = { viewer: 1, member: 2, admin: 3 };
  if (cur && rank[cur.role] >= rank[role]) return;
  await setProjectMember(env, actor, projectId, { email, role });
}

/** POST /link/requests: make (or update) the request's project. Answers { project_id, created, url }. */
export async function linkRequest(env, ctx, body) {
  const b = cleanRequest(body, env);
  const existing = await env.DB.prepare('SELECT * FROM request_links WHERE link_id = ?').bind(b.link_id).first();
  if (existing) return updateLinked(env, ctx, existing, b);
  const made = await env.DB.prepare("SELECT id FROM projects WHERE source = 'requests' AND source_ref = ?").bind(b.link_id).first();
  if (made) throw new HttpError(409, 'That project is still being set up. Try again in a moment.', { code: 'in_progress' });
  // Staging only (a no-op in production): the Requests twin's demo, seeded again, takes over its earlier projects.
  const reused = await reuseDemoProject(env, b);
  if (reused) return updateLinked(env, ctx, reused, b);

  const workspaceId = await getSetting(env, 'requests_workspace_id');
  if (!workspaceId) throw new HttpError(409, 'No workspace is set for Marketing Requests yet (Settings → Integrations).', { code: 'not_configured' });
  const map = parseJson(await getSetting(env, 'requests_templates'), {});
  const tpl = templateFor(map, b.type_id);
  const actor = actorFor(b.approver);
  const description = [
    `From Marketing Requests: ${b.request_ref}${b.type_name ? ` (${b.type_name})` : ''}.`,
    b.url ? `Request: ${b.url}` : '',
    'The brief and the files are under “Brief from Marketing Requests” at the top of this project.',
  ].filter(Boolean).join('\n');
  let id;
  try {
    ({ id } = await createProject(env, actor, {
      workspace_id: workspaceId, name: b.title,
      // The marketing task framework sends the request's own steps: no template then (Settings → Integrations
      // templates are for requests without steps, e.g. sent before the framework).
      template: b.steps.length ? null : builtIn(tpl) || /^[a-z0-9]{6,40}$/.test(tpl) ? tpl : DEFAULT_TEMPLATE,
      description, source: 'requests', source_ref: b.link_id,
    }));
  } catch (e) {
    // Another call for the same request won the race (unique index on source, source_ref): answer with its project.
    const won = await env.DB.prepare("SELECT id FROM projects WHERE source = 'requests' AND source_ref = ?").bind(b.link_id).first();
    if (won) throw new HttpError(409, 'That project is still being set up. Try again in a moment.', { code: 'in_progress' });
    throw e;
  }
  const ts = nowIso();
  if (b.due_date) await env.DB.prepare('UPDATE projects SET due_date = ? WHERE id = ?').bind(b.due_date, id).run();
  // People: the first assignee runs the project (admin), other assignees are members, the requester follows it
  // (viewer), the approver is recorded and can follow it (viewer).
  const [lead, ...others] = b.assignees;
  // The request type's owner (its team's lead) manages the project's settings and permissions; the person doing the
  // work runs it day to day as a member (owner, 31 Dec 2026). Without a type owner (no lead set), the first assignee.
  if (b.type_owner) await addPerson(env, actor, id, b.type_owner, 'admin');
  if (lead) await addPerson(env, actor, id, lead, b.type_owner && b.type_owner !== lead ? 'member' : 'admin');
  for (const e of others) await addPerson(env, actor, id, e, 'member');
  if (b.requester) await addPerson(env, actor, id, b.requester, 'viewer');
  // The approver was added as admin by createProject; keep them as a viewer unless they are also doing the work.
  if (!b.assignees.includes(b.approver) && b.approver !== b.type_owner) await env.DB.prepare("UPDATE project_members SET role = 'viewer' WHERE project_id = ? AND email = ?").bind(id, b.approver).run();

  const deliver = await createTask(env, ctx, actor, {
    project_id: id, title: `Deliver: ${b.title}`.slice(0, 300), position: 'top', assignee: lead || null, due_date: b.due_date, priority: 'high',
    description: [`The brief and the files are on the project (Brief from Marketing Requests).`, b.url ? `Request ${b.request_ref}: ${b.url}` : ''].filter(Boolean).join('\n\n'),
  });
  const follow = [b.requester, ...others].filter(Boolean);
  if (follow.length) {
    await env.DB.batch(follow.map((e) => env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(deliver.id, e, b.approver, ts)));
  }
  await env.DB.prepare(`INSERT INTO request_links (link_id, project_id, request_ref, request_url, type_id, type_name, deliver_task_id, brief, files, requester,
    approver, assignees, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(b.link_id, id, b.request_ref, b.url, b.type_id, b.type_name, deliver.id, JSON.stringify(b.brief), JSON.stringify(b.files), b.requester,
      b.approver, JSON.stringify(b.assignees), b.due_date, ts, ts).run();
  await linkItems(env, actor, deliver.id, b);
  if (b.steps.length) await addSteps(env, ctx, actor, id, lead, b);
  await audit(env.DB, b.approver, 'integration.requests.create', id, { request: b.request_ref, template: b.steps.length ? 'steps' : tpl, steps: b.steps.length, via: 'marketing-requests' });
  return [{ project_id: id, created: true, url: appUrl(env, `/p/${id}`) }, 201];
}

/**
 * The request's steps as tasks (the marketing task framework): one section per team, each task with its person and
 * dates, each waiting for the one before ("blocked by"), so finishing a step tells the next person it's their turn
 * (the unblocked alert). Only the first step's person hears about it now; the others hear when it's their turn.
 * Requester, outside and lead steps go to the owner, who chases them. The owner runs the project (its owner gets the
 * overdue alerts too), and each team's lead is told when a step is LEAD_ESCALATION_DAYS working days late.
 */
async function addSteps(env, ctx, actor, projectId, owner, b) {
  const ts = nowIso();
  // Resumable: each step's task is recorded (request_step_tasks), so a retry after a failure part-way adds only the
  // steps still missing, in place, and never a second copy.
  const { results: made } = await env.DB.prepare('SELECT step_key, task_id FROM request_step_tasks WHERE link_id = ?').bind(b.link_id).all();
  const done = new Map(made.map((m) => [m.step_key, m.task_id]));
  const { results: secs } = await env.DB.prepare('SELECT id, name FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
  const byName = new Map(secs.map((x) => [x.name, x.id]));
  const sections = {};
  for (const t of ['P', 'G', 'B', 'Q', 'X', 'L']) {
    if (!b.steps.some((s) => s.team === t)) continue;
    const name = t === 'Q' || t === 'X' ? 'Requester and outside' : STEP_TEAMS[t];
    if (!byName.has(name)) byName.set(name, await addSection(env, projectId, name, null));
    sections[t] = byName.get(name);
  }
  const people = new Set(b.steps.map((s) => s.assignee).filter((e) => e && e !== owner));
  for (const e of people) await addPerson(env, actor, projectId, e, 'member');
  // Team leads oversee and step in when they choose (owner, 28 Dec 2026): members, so they can take or hand off a step.
  for (const e of new Set(b.steps.map((s) => s.escalate_to).filter((e) => e && e !== owner && !people.has(e)))) await addPerson(env, actor, projectId, e, 'member');
  if (owner) {
    await env.DB.prepare('UPDATE projects SET owner_email = ? WHERE id = ?').bind(owner, projectId).run();
    await quietly('overdue rule', () => setAutomation(env, { ...actor, email: owner }, projectId, 'overdue_alert', { enabled: true, config: { owner: true } }), null);
  }
  let prev = null;
  let first = !done.size;
  for (const [i, s] of b.steps.entries()) {
    const key = s.key || `step${i}`;
    if (done.has(key)) {
      if (!s.after && done.get(key)) prev = done.get(key);
      first = false;
      continue;
    }
    // Claim the step first: two calls at once (a retry while the first is still working) never both make it.
    const claim = await env.DB.prepare("INSERT OR IGNORE INTO request_step_tasks (link_id, step_key, task_id, created_at) VALUES (?, ?, '', ?)").bind(b.link_id, key, ts).run();
    if (!claim.meta || claim.meta.changes !== 1) {
      const other = await env.DB.prepare('SELECT task_id FROM request_step_tasks WHERE link_id = ? AND step_key = ?').bind(b.link_id, key).first();
      if (other && other.task_id && !s.after) prev = other.task_id;
      first = false;
      continue;
    }
    const who = s.team === 'Q' ? 'the requester' : s.team === 'X' ? 'someone outside marketing' : null;
    const assignee = TEAM_IS_MARKETING[s.team] && s.assignee ? s.assignee : owner;
    const task = await createTask(env, ctx, actor, {
      project_id: projectId, section_id: sections[s.team] || sections.Q, title: who ? `${s.title} (${who})` : s.title,
      description: [s.detail, who ? `This step is done by ${who}; you chase it and tick it off.` : '', s.after ? 'After delivery.' : '', b.url ? `Request ${b.request_ref}: ${b.url}` : '']
        .filter(Boolean).join('\n\n'),
      assignee: assignee || null, start_date: s.start_date, due_date: s.due_date, quiet: !first,
    });
    await env.DB.prepare('UPDATE request_step_tasks SET task_id = ? WHERE link_id = ? AND step_key = ?').bind(task.id, b.link_id, key).run();
    // Repeat work: the same step of the same kind of request, as it really went before (src/learn.js).
    if (s.assignee) await quietly('estimate', () => fillEstimate(env, task.id, capacityFor(env)), null);
    // Each step waits for the one before (the unblocked alert is "your turn"); steps after delivery wait for nothing.
    if (prev && !s.after) await env.DB.prepare('INSERT OR IGNORE INTO task_deps (task_id, blocked_by, created_by, created_at) VALUES (?, ?, ?, ?)').bind(task.id, prev, actor.email, ts).run();
    if (s.escalate_to && TEAM_IS_MARKETING[s.team]) {
      await env.DB.prepare('INSERT OR IGNORE INTO task_escalations (task_id, email, created_at) VALUES (?, ?, ?)').bind(task.id, s.escalate_to, ts).run();
    }
    if (!s.after) prev = task.id;
    first = false;
  }
}
const TEAM_IS_MARKETING = { P: true, G: true, B: true };

/** The request, its files and its Asset Library references as linked items on the Deliver task (docs/SPEC.md). */
async function linkItems(env, actor, taskId, b) {
  if (b.url) await upsertLink(env, actor, taskId, { type: 'request', ref_id: b.request_ref, url: b.url, title: b.title, status: 'Approved' });
  for (const f of b.files) {
    if (f.kind === 'library') {
      await upsertLink(env, actor, taskId, { type: 'asset', ref_id: f.asset_id, url: f.url, title: f.name });
      await rememberAsset(env, taskId, f.asset_id, b.approver);
    } else {
      const ref = (f.url.match(/\/api\/files\/([\w-]{1,80})$/) || [])[1];
      if (ref) await upsertLink(env, actor, taskId, { type: 'file', ref_id: ref, url: f.url, title: f.name });
    }
  }
}

/** A re-send for a request that already has its project: new assignees join, new files are linked. */
async function updateLinked(env, ctx, row, b) {
  const project = await env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(row.project_id).first();
  const out = { project_id: row.project_id, created: false, url: appUrl(env, `/p/${row.project_id}`) };
  if (!project || project.trashed_at) return out;
  const actor = actorFor(b.approver);
  const had = parseJson(row.assignees, []);
  const fresh = b.assignees.filter((e) => !had.includes(e));
  for (const e of fresh) await addPerson(env, actor, project.id, e, had.length ? 'member' : 'admin');
  if (fresh.length && row.deliver_task_id) {
    const t = await env.DB.prepare('SELECT assignee_email, trashed_at FROM tasks WHERE id = ?').bind(row.deliver_task_id).first();
    if (t && !t.trashed_at && !t.assignee_email) await updateTask(env, ctx, actor, row.deliver_task_id, { assignee: fresh[0] });
  }
  if (b.requester && b.requester !== row.requester) await addPerson(env, actor, project.id, b.requester, 'viewer');
  if (row.deliver_task_id) await linkItems(env, actor, row.deliver_task_id, b).catch((e) => console.error('request links', e && e.message));
  // The request's steps: any still missing (a first try that failed part-way) are added now.
  if (b.steps.length) await addSteps(env, ctx, actor, project.id, had[0] || b.assignees[0] || null, b);
  await env.DB.prepare('UPDATE request_links SET assignees = ?, files = ?, brief = ?, updated_at = ? WHERE link_id = ?')
    .bind(JSON.stringify([...new Set([...had, ...b.assignees])]), JSON.stringify(b.files), JSON.stringify(b.brief), nowIso(), row.link_id).run();
  return out;
}

/** Done / total over the project's top-level tasks (not counting a recurring task's next occurrence), and the next open due date. */
export async function projectStats(env, projectId) {
  // The next one of a recurring series (made when the previous one is done) doesn't keep a project open forever.
  const [counts, next] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS done, MAX(completed_at) AS last_done
      FROM tasks WHERE project_id = ? AND parent_id IS NULL AND trashed_at IS NULL
      AND NOT (completed_at IS NULL AND series_id IS NOT NULL AND series_id != id)`).bind(projectId),
    env.DB.prepare(`SELECT title, due_date FROM tasks WHERE project_id = ? AND parent_id IS NULL AND trashed_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL
      ORDER BY due_date, rank LIMIT 1`).bind(projectId),
  ]);
  const c = counts.results[0] || {};
  const total = Number(c.total) || 0;
  const done = Number(c.done) || 0;
  return { total, done, percent: total ? Math.round((done / total) * 100) : 0, complete: total > 0 && done === total, completed_at: total > 0 && done === total ? c.last_done : null,
    next_due: next.results[0] ? { date: next.results[0].due_date, title: next.results[0].title } : null };
}
export function statusLabel(p, s, requestState = null) {
  if (p.trashed_at || requestState === 'cancelled') return 'Cancelled';
  if (requestState === 'delivered') return 'Delivered';
  if (p.archived_at) return s.complete ? 'Complete' : 'Archived';
  if (s.complete) return 'Complete';
  if (!s.done) return 'Planned';
  return 'In progress';
}

/** GET /link/requests/<link_id>/status (Worker to Worker): only whether it is complete. */
export async function requestStatus(env, linkId) {
  if (!LINK_RE.test(String(linkId || ''))) throw notFound();
  const row = await env.DB.prepare('SELECT project_id FROM request_links WHERE link_id = ?').bind(linkId).first();
  if (!row) throw notFound();
  const s = await projectStats(env, row.project_id);
  return { project_id: row.project_id, complete: s.complete, percent: s.percent, completed_at: s.completed_at };
}

// ---------------------------------------------------------------- the request's own state (Requests → Tasks)

const STATE_IN = { delivered: 'delivered', accepted: 'delivered', closed: 'delivered', cancelled: 'cancelled', reopened: null };

/**
 * POST /link/requests/<link_id>/state { state, at?, by? } (Worker to Worker). The request was delivered (or accepted, or
 * closed), cancelled or reopened in Marketing Requests, the system of record for it. Idempotent: the same state twice
 * changes nothing the second time.
 *   delivered  the Deliver task is done; the project shows "Delivered" (progress, brief). Other open tasks are never
 *              closed silently: the project's admins get one Inbox item asking them to close them or archive the project.
 *   cancelled  the project is archived (nothing deleted; restore it from the archive).
 *   reopened   the mark goes; a project this archived comes back.
 */
export async function setRequestState(env, ctx, linkId, body) {
  if (!LINK_RE.test(String(linkId || ''))) throw notFound();
  const raw = String((body && body.state) || '');
  if (!(raw in STATE_IN)) throw bad('state must be delivered, accepted, closed, cancelled or reopened.');
  const next = STATE_IN[raw];
  const row = await env.DB.prepare('SELECT * FROM request_links WHERE link_id = ?').bind(linkId).first();
  // code no_link: Requests can stop sending (a plain 404 would mean an older Tasks without this route: it retries).
  if (!row) throw new HttpError(404, 'Not found.', { code: 'no_link' });
  const project = await env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(row.project_id).first();
  const out = { project_id: row.project_id, state: next, changed: false };
  if (!project || project.trashed_at) return out;
  if ((row.request_state || null) === next) return out;
  const by = cleanEmails([body && body.by].filter(Boolean), env)[0] || row.approver;
  const actor = actorFor(by);
  const ts = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(String((body && body.at) || '')) ? body.at : nowIso();
  // Claim the change first (compare-and-set on the old state), so two calls at once act once.
  const claim = await env.DB.prepare(`UPDATE request_links SET request_state = ?, request_state_at = ?, updated_at = ?
    WHERE link_id = ? AND request_state IS ?`).bind(next, ts, nowIso(), linkId, row.request_state || null).run();
  if (!claim.meta || !claim.meta.changes) return out;
  out.changed = true;
  const deliver = row.deliver_task_id
    ? await env.DB.prepare('SELECT * FROM tasks WHERE id = ? AND trashed_at IS NULL').bind(row.deliver_task_id).first() : null;
  const label = { delivered: 'Delivered', cancelled: 'Cancelled' }[next] || 'Approved';
  if (deliver && row.request_url) {
    await upsertLink(env, actor, deliver.id, { type: 'request', ref_id: row.request_ref, url: row.request_url, title: project.name, status: label })
      .catch((e) => console.error('request link status', e && e.message));
  }
  if (next === 'delivered') {
    if (deliver && !deliver.completed_at) await updateTask(env, ctx, actor, deliver.id, { status: 'done' });
    const { results: open } = await env.DB.prepare(`SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULL AND trashed_at IS NULL AND completed_at IS NULL
      AND NOT (series_id IS NOT NULL AND series_id != id)`).bind(project.id).all();
    out.open_tasks = open.length;
    if (open.length && !project.archived_at) {
      const { results: admins } = await env.DB.prepare("SELECT email FROM project_members WHERE project_id = ? AND role = 'admin'").bind(project.id).all();
      await notifyProject(env, { project_id: project.id, kind: 'request_delivered', recipients: admins.map((a) => a.email).filter((e) => e !== by),
        snippet: `${row.request_ref} was delivered in Marketing Requests. ${open.length} ${open.length === 1 ? 'task is' : 'tasks are'} still open: close ${open.length === 1 ? 'it' : 'them'}, or archive the project.` });
    }
  } else if (next === 'cancelled') {
    if (!project.archived_at) {
      await env.DB.batch([
        env.DB.prepare('UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL').bind(ts, ts, project.id),
        env.DB.prepare('UPDATE request_links SET request_archived_at = ? WHERE link_id = ?').bind(ts, linkId),
      ]);
      out.archived = true;
    }
  } else if (row.request_archived_at) {
    // Reopened: a project archived because the request was cancelled comes back (one archived by a person stays).
    await env.DB.batch([
      env.DB.prepare('UPDATE projects SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at = ?').bind(nowIso(), project.id, row.request_archived_at),
      env.DB.prepare('UPDATE request_links SET request_archived_at = NULL WHERE link_id = ?').bind(linkId),
    ]);
    out.unarchived = true;
  }
  if (deliver) await logActivity(env, by, deliver, 'request_state', { state: next || 'reopened', ref: row.request_ref });
  await audit(env.DB, by, 'integration.requests.state', project.id, { request: row.request_ref, state: next || 'reopened', from: row.request_state || null, via: 'marketing-requests' });
  return out;
}

/** GET /api/integrations/requests/<link_id>/progress: as the person; 404 unless they can see the project here. */
export async function requestProgress(env, user, linkId) {
  if (!LINK_RE.test(String(linkId || ''))) throw notFound();
  const row = await env.DB.prepare('SELECT project_id, request_state, request_state_at FROM request_links WHERE link_id = ?').bind(linkId).first();
  if (!row) throw notFound();
  const { project } = await projectAccess(env, user, row.project_id); // 404 when they can't see it
  const s = await projectStats(env, project.id);
  return { project_id: project.id, url: appUrl(env, `/p/${project.id}`), name: project.name, status: statusLabel(project, s, row.request_state),
    request_state: row.request_state || null, request_state_at: row.request_state_at || null, ...s };
}

/** GET /api/integrations/projects/<id>/request: the brief and files for the project page (anyone who can see it). */
export async function projectRequest(env, user, projectId) {
  await projectAccess(env, user, projectId);
  const row = await env.DB.prepare('SELECT * FROM request_links WHERE project_id = ?').bind(projectId).first();
  if (!row) throw notFound('This project didn’t come from Marketing Requests.');
  return {
    request: { ref: row.request_ref, url: row.request_url, type_name: row.type_name, due_date: row.due_date, requester: row.requester, approver: row.approver,
      brief: parseJson(row.brief, []), files: parseJson(row.files, []), deliver_task_id: row.deliver_task_id, approved_at: row.created_at,
      state: row.request_state || null, state_at: row.request_state_at || null },
  };
}

// ---------------------------------------------------------------- Settings → Integrations (owners and admins)

const canSet = (user) => user.app === 'owner' || user.app === 'admin';

/** The request types, from Marketing Requests as this person (its GET /api/catalog), or none if it can't answer. */
async function requestTypes(env, request) {
  const binding = env.REQUESTS;
  const cookie = String((request && request.headers.get('cookie')) || '').split(/;\s*/)
    .filter((c) => ['yondr_session', ...(env.STAGING === '1' ? ['yondr_test_session'] : [])].includes(c.split('=')[0].trim())).join('; ');
  if (!binding || typeof binding.fetch !== 'function' || !cookie) return null;
  try {
    const res = await binding.fetch(new Request('https://requests.overyondrdev.com/api/catalog', { headers: { cookie, accept: 'application/json', 'user-agent': 'yondr-tasks' }, signal: AbortSignal.timeout(2500) }));
    if (!res.ok) return null;
    const b = await res.json().catch(() => null);
    return b && Array.isArray(b.types) ? b.types.filter((t) => t && /^[\w-]{1,40}$/.test(String(t.id))).map((t) => ({ id: t.id, name: str(t.name, 80) || t.id })).slice(0, 100) : null;
  } catch { return null; }
}

/** The request types seen on linked requests: one per type id, with the name of its most recent request. */
export async function seenTypes(env) {
  const { results } = await env.DB.prepare(`SELECT type_id, type_name FROM request_links WHERE type_id IS NOT NULL
    ORDER BY updated_at DESC, created_at DESC`).all();
  const byId = new Map();
  for (const t of results) if (!byId.has(t.type_id)) byId.set(t.type_id, { id: t.type_id, name: t.type_name || t.type_id });
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /api/integrations/settings */
export async function getIntegrationSettings(env, user, request, workspaceParam) {
  if (!canSet(user)) throw forbidden('Only owners and admins of Yondr Tasks can change integrations.');
  const workspaceId = await getSetting(env, 'requests_workspace_id');
  const ws = workspaceParam || workspaceId;
  const [workspaces, types, tpls] = await Promise.all([
    myWorkspaces(env, user), requestTypes(env, request), ws ? listTemplates(env, user, ws).catch(() => ({ templates: [] })) : Promise.resolve(null),
  ]);
  const known = types || (await seenTypes(env));
  return {
    requests: {
      workspace_id: workspaceId, templates: parseJson(await getSetting(env, 'requests_templates'), {}), default_template: DEFAULT_TEMPLATE,
      // types_from 'seen': Marketing Requests couldn't be asked just now, so these are the types of earlier requests
      // (one per type, its latest name); the page says so.
      types: known, types_from: types ? 'requests' : 'seen', linked: (await env.DB.prepare('SELECT COUNT(*) AS n FROM request_links').first()).n,
    },
    workspaces: workspaces.map((w) => ({ id: w.id, name: w.name })),
    templates: tpls ? tpls.templates.map((t) => ({ id: t.id, name: t.name, built_in: !!t.built_in })) : [],
  };
}

/** PUT /api/integrations/settings { requests: { workspace_id, templates: { <type_id | '*'>: <template id> } } } */
export async function putIntegrationSettings(env, user, request, b) {
  if (!canSet(user)) throw forbidden('Only owners and admins of Yondr Tasks can change integrations.');
  const r = (b && b.requests) || {};
  if ('workspace_id' in r) {
    const id = r.workspace_id ? str(r.workspace_id, 40) : '';
    if (id) {
      const w = await env.DB.prepare('SELECT id FROM workspaces WHERE id = ? AND archived_at IS NULL').bind(id).first();
      if (!w) throw bad('Choose a workspace.');
    }
    await putSetting(env, user, 'requests_workspace_id', id);
    await audit(env.DB, user.email, 'integration.requests.workspace', id || null, {});
  }
  if ('templates' in r) {
    const ws = await getSetting(env, 'requests_workspace_id');
    const allowed = new Set(ws ? (await listTemplates(env, user, ws)).templates.map((t) => t.id) : []);
    const clean = {};
    for (const [k, v] of Object.entries(r.templates && typeof r.templates === 'object' ? r.templates : {})) {
      if (!/^([\w-]{1,40}|\*)$/.test(k) || typeof v !== 'string' || !v) continue;
      if (!allowed.has(v) && !builtIn(v)) throw bad('Choose a template from this workspace.');
      clean[k] = v;
    }
    await putSetting(env, user, 'requests_templates', JSON.stringify(clean));
    await audit(env.DB, user.email, 'integration.requests.templates', null, { types: Object.keys(clean).length });
  }
  return getIntegrationSettings(env, user, request);
}

