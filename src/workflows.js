// Workflows (owner, 31 Dec 2026): "The individual's board is their board. When they invite or request people that
// turns into a project." A card on My board becomes an open workflow (privacy 'open', source 'board') that its owner
// runs: they manage its settings and can make the people they invite admins too. Anyone in the workspace can join an
// open workflow without asking; its owner can remove them (then they can't see it or rejoin unless invited again).
// Projects made from Marketing Requests are managed by the lead of the request type's owning team (src/integrations/
// requests.js), who can make other marketing people admins (setProjectMember, src/projects.js).
import { projectAccess, taskAccess } from './access.js';
import { bad } from './http.js';
import { createProject } from './projects.js';
import { moveTaskToProject } from './tasks.js';
import { createAsk, decide, authorityOf } from './asks.js';
import { lines } from './lines.js';
import { notifyTask } from './inbox.js';
import { getSetting } from './integrations/requests.js';
import { audit, cleanEmails, nowIso, str } from './util.js';

/** The workspace a person's workflows go in: Marketing Requests' workspace if they're in it, else their first. */
async function homeWorkspace(env, user) {
  const pref = await getSetting(env, 'requests_workspace_id').catch(() => null);
  const { results } = await env.DB.prepare(`SELECT wm.workspace_id, wm.role FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
    WHERE wm.email = ? AND w.archived_at IS NULL AND wm.role IN ('owner', 'admin', 'member') ORDER BY wm.added_at`).bind(user.email).all();
  const mine = results.map((r) => r.workspace_id);
  if (pref && mine.includes(pref)) return pref;
  return mine[0] || null;
}

/**
 * POST /api/tasks/:id/share: a My board card becomes a workflow, with people invited and/or one person asked to take
 * it. body = { name?, invite?: [emails], ask?: { to, due_date?, note? } }. Answers { project_id }.
 */
export async function shareCard(env, ctx, user, taskId, b = {}) {
  const { task, project: board } = await taskAccess(env, user, str(taskId, 40), 'edit');
  if (!board.is_personal) throw bad('This task is already in a project. Invite people from the project’s Members.');
  if (task.parent_id) throw bad('Share the whole card, not a subtask.');
  const invite = cleanEmails(Array.isArray(b.invite) ? b.invite : [], env).filter((e) => e !== user.email).slice(0, 20);
  const askTo = b.ask && cleanEmails([b.ask.to], env)[0];
  if (!invite.length && !askTo) throw bad('Pick at least one colleague to invite or ask.');
  const workspaceId = await homeWorkspace(env, user);
  if (!workspaceId) throw bad('You’re not in a workspace yet, so this can’t become a project. Ask an admin to add you.');
  const { id } = await createProject(env, user, {
    workspace_id: workspaceId, name: str(b.name, 120) || task.title, privacy: 'open', source: 'board', source_ref: task.id,
    description: 'Started from a card on My board.',
  });
  // Its owner runs it (createProject made them admin); the card moves in, still theirs.
  await env.DB.prepare('UPDATE projects SET owner_email = ? WHERE id = ?').bind(user.email, id).run();
  await moveTaskToProject(env, ctx, user, task.id, id);
  const { project } = await projectAccess(env, user, id, 'manage');
  const ts = nowIso();
  for (const e of new Set([...invite, ...(askTo ? [askTo] : [])])) {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'member', ?, ?) ON CONFLICT(project_id, email) DO NOTHING").bind(id, e, user.email, ts),
      env.DB.prepare("INSERT OR IGNORE INTO workspace_members (workspace_id, email, role, added_by, added_at) VALUES (?, ?, 'guest', ?, ?)").bind(workspaceId, e, user.email, ts),
    ]);
  }
  const row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(task.id).first();
  if (invite.length) await notifyTask(env, ctx, { task: row, kind: 'invited', actor: user.email, recipients: invite, snippet: `Invited you to “${project.name}”` });
  if (askTo) {
    const map = await lines(env, user);
    const authority = authorityOf(user, project);
    if (decide(map, authority, askTo) === 'assign') {
      await env.DB.prepare('UPDATE tasks SET assignee_email = ?, due_date = COALESCE(?, due_date), updated_at = ?, updated_by = ? WHERE id = ?')
        .bind(askTo, b.ask.due_date || null, ts, user.email, task.id).run();
      await notifyTask(env, ctx, { task: row, kind: 'assigned', actor: user.email, recipients: [askTo], snippet: row.title });
    } else {
      await createAsk(env, ctx, { from: user.email, task: row, project, kind: 'task', to: askTo, due: b.ask.due_date || null, note: str(b.ask.note, 1000) });
    }
  }
  await audit(env.DB, user.email, 'project.from_board', id, { task: task.id, invited: invite.length, asked: !!askTo });
  return { project_id: id };
}

/** POST /api/projects/:id/join: join an open workflow (no asking; its owner can remove you). */
export async function joinProject(env, user, projectId) {
  const p = await env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(str(projectId, 40)).first();
  if (!p || p.trashed_at || p.privacy !== 'open') throw bad('Only open workflows can be joined. Ask its owner to invite you.');
  await projectAccess(env, user, p.id, 'view'); // workspace members can see it (not someone it removed)
  const ts = nowIso();
  await env.DB.prepare("INSERT INTO project_members (project_id, email, role, added_by, added_at) VALUES (?, ?, 'member', ?, ?) ON CONFLICT(project_id, email) DO NOTHING")
    .bind(p.id, user.email, user.email, ts).run();
  await audit(env.DB, user.email, 'project.join', p.id, {});
  return { ok: true };
}

/** Removing someone from an open workflow keeps them out (until invited again). Called by setProjectMember. */
export async function rememberRemoval(env, user, project, email) {
  if (project.privacy !== 'open' || email === user.email) return;
  await env.DB.prepare('INSERT OR REPLACE INTO project_removed (project_id, email, removed_by, removed_at) VALUES (?, ?, ?, ?)').bind(project.id, email, user.email, nowIso()).run();
}

/** Open workflows I could join (in my workspaces, not mine yet). */
export async function joinable(env, user) {
  const { results } = await env.DB.prepare(`SELECT p.id, p.name, p.owner_email, p.color, p.updated_at FROM projects p
    JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.email = ? AND wm.role IN ('owner', 'admin', 'member')
    LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.email = ?
    LEFT JOIN project_removed pr ON pr.project_id = p.id AND pr.email = ?
    WHERE p.privacy = 'open' AND p.trashed_at IS NULL AND p.archived_at IS NULL AND pm.email IS NULL AND pr.email IS NULL
    ORDER BY p.updated_at DESC LIMIT 50`).bind(user.email, user.email, user.email).all();
  return { workflows: results };
}

