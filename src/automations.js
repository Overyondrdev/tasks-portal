// Automations: ten presets per project, each a plain-language toggle (public/js/rules.js has the list and the words).
// No rule builder. Project admins turn them on and off (manage); everyone who can see the project sees which are on.
//
//   Event rules run right after the change that triggers them (src/tasks.js calls afterCreate / afterUpdate /
//   afterChecklist): review_assign, subtasks_review, checklist_review, section_assignee, assign_creator. Their own
//   changes are made by SYSTEM ("Automation") through the same updateTask, so roles, history and alerts work as
//   usual, and the history says "Done automatically by rule X".
//   Alert rules change who hears what (src/tasks.js afterComplete, src/jobs.js dueAlerts): done_notify,
//   unblocked_notify, overdue_alert. On by default: they are the phase-1 alerts, now with a per-project switch.
//   Scheduled rules run with the background jobs (no extra cron): weekly_tasks, start_doing.
//
// Rules never loop. Every automatic change carries the chain of rules that led to it (`via`); a rule never fires when
// it is already in the chain, and a chain stops after MAX_CHAIN (canFire). Scheduled rules claim each
// (rule, project, task or date) once in automation_runs, so a run never repeats.
import { appRoleOf, projectAccess } from './access.js';
import { bad } from './http.js';
import { createTask, updateTask } from './tasks.js';
import { mustDirect } from './scheduling.js';
import { canFire, cleanConfig, PRESET_IDS, PRESETS } from '../public/js/rules.js';
import { cleanEmails, nowIso, parseJson, quietly } from './util.js';
import { prefsFor } from './prefs.js';
import { todayIn, weekday } from '../public/js/dates.js';

/** The rules' own changes are made by this "person": every right, never a recipient of alerts. */
export const SYSTEM = Object.freeze({ email: 'automation', name: 'Automation', app: 'owner', system: true });

/** All presets for a project, with defaults: Map(id → { enabled, config }). Cached briefly per isolate. */
const cache = new Map();
export function forgetRules(projectId) { if (projectId) cache.delete(projectId); else cache.clear(); }
export async function rulesFor(env, projectId) {
  const hit = cache.get(projectId);
  if (hit && hit.at > Date.now() - 5000 && hit.db === env.DB) return hit.rules;
  const { results } = await env.DB.prepare('SELECT preset, enabled, config FROM automations WHERE project_id = ?').bind(projectId).all();
  const saved = new Map(results.map((r) => [r.preset, r]));
  const rules = new Map(PRESETS.map((p) => {
    const s = saved.get(p.id);
    return [p.id, { enabled: s ? !!s.enabled : p.on, config: s ? parseJson(s.config, {}) : {} }];
  }));
  cache.set(projectId, { at: Date.now(), rules, db: env.DB });
  if (cache.size > 500) cache.clear();
  return rules;
}
/** The rule when it is on for the project, else null. */
export async function ruleOn(env, projectId, id) {
  const r = (await rulesFor(env, projectId)).get(id);
  return r && r.enabled ? r : null;
}

// ---------------------------------------------------------------- the API

export async function getAutomations(env, user, projectId) {
  const { level } = await projectAccess(env, user, projectId);
  const rules = await rulesFor(env, projectId);
  return { can_manage: level === 'manage', rules: PRESETS.map((p) => ({ id: p.id, ...rules.get(p.id) })) };
}

/** Turn a preset on or off, or change its settings. Project admins only. */
export async function setAutomation(env, user, projectId, id, b) {
  const { project } = await projectAccess(env, user, projectId, 'manage');
  if (project.is_personal) throw bad('Your own list has no automations.');
  if (!PRESET_IDS.includes(id)) throw bad('Unknown automation.');
  const cur = (await rulesFor(env, projectId)).get(id);
  const enabled = 'enabled' in b ? !!b.enabled : cur.enabled;
  const config = 'config' in b ? cleanConfig(id, b.config, (e) => cleanEmails(e, env)[0] || null) : cur.config;
  if (enabled && id === 'review_assign' && !config.approver) throw bad('Pick the approver first.');
  // A rule that gives work to people may only name people the person setting it up may assign (src/scheduling.js):
  // the rule runs as Automation later, so this is where the reporting-line rule is checked.
  const named = new Set();
  (function walk(v) { if (typeof v === 'string' && v.includes('@')) named.add(v.toLowerCase()); else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(config);
  for (const e of named) await mustDirect(env, user, e, 'This rule would give them work.');
  if (id === 'section_assignee' && config.rules) {
    const { results } = await env.DB.prepare('SELECT id FROM sections WHERE project_id = ? AND archived_at IS NULL').bind(projectId).all();
    const ok = new Set(results.map((r) => r.id));
    config.rules = config.rules.filter((r) => ok.has(r.section_id));
  }
  await env.DB.prepare(`INSERT INTO automations (project_id, preset, enabled, config, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, preset) DO UPDATE SET enabled = excluded.enabled, config = excluded.config, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(projectId, id, enabled ? 1 : 0, JSON.stringify(config), user.email, nowIso()).run();
  forgetRules(projectId);
  return { id, enabled, config };
}

// ---------------------------------------------------------------- event rules

/** After a task is created. Returns true when a rule changed it. */
export async function afterCreate(env, ctx, user, row, via = []) {
  if (row.parent_id || row.assignee_email) return false;
  const rules = await rulesFor(env, row.project_id);
  const sec = rules.get('section_assignee');
  if (sec.enabled && canFire(via, 'section_assignee')) {
    const r = (sec.config.rules || []).find((x) => x.section_id === row.section_id);
    if (r && r.assignee) {
      const out = await quietly('rule section_assignee', () => updateTask(env, ctx, SYSTEM, row.id, { assignee: r.assignee }, { via: [...via, 'section_assignee'] }), null);
      if (out && out.changed) return true;
    }
  }
  const mine = rules.get('assign_creator');
  if (mine.enabled && canFire(via, 'assign_creator') && !user.system && user.email) {
    const out = await quietly('rule assign_creator', () => updateTask(env, ctx, SYSTEM, row.id, { assignee: user.email }, { via: [...via, 'assign_creator'] }), null);
    if (out && out.changed) return true;
  }
  return false;
}

/** After a task changed (status, completion…). `before` and `row` are the database rows. */
export async function afterUpdate(env, ctx, user, before, row, via = []) {
  const rules = await rulesFor(env, row.project_id);
  // Moved to Review → the approver.
  const ra = rules.get('review_assign');
  if (ra.enabled && canFire(via, 'review_assign') && row.status === 'review' && before.status !== 'review' && ra.config.approver && row.assignee_email !== ra.config.approver) {
    await quietly('rule review_assign', () => updateTask(env, ctx, SYSTEM, row.id, { assignee: ra.config.approver }, { via: [...via, 'review_assign'] }));
  }
  // A subtask was completed: when all of its parent's subtasks are done, the parent moves to Review.
  if (row.parent_id && row.completed_at && !before.completed_at) {
    const parentRules = await rulesFor(env, row.project_id);
    const sr = parentRules.get('subtasks_review');
    if (sr.enabled && canFire(via, 'subtasks_review')) {
      const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_id = ? AND trashed_at IS NULL AND completed_at IS NULL').bind(row.parent_id).first();
      const parent = await env.DB.prepare('SELECT status, completed_at, trashed_at FROM tasks WHERE id = ?').bind(row.parent_id).first();
      if (left && left.n === 0 && parent && !parent.completed_at && !parent.trashed_at && (parent.status === 'todo' || parent.status === 'doing')) {
        await quietly('rule subtasks_review', () => updateTask(env, ctx, SYSTEM, row.parent_id, { status: 'review' }, { via: [...via, 'subtasks_review'] }));
      }
    }
  }
}

/** After a checklist item was ticked: every item ticked → Review. */
export async function afterChecklist(env, ctx, user, taskId, via = []) {
  const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(taskId).first();
  if (!task || task.completed_at || task.trashed_at || !(task.status === 'todo' || task.status === 'doing')) return;
  const cr = await ruleOn(env, task.project_id, 'checklist_review');
  if (!cr || !canFire(via, 'checklist_review')) return;
  const c = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(done) AS d FROM checklist_items WHERE task_id = ? AND archived_at IS NULL').bind(taskId).first();
  if (c && c.n > 0 && c.d === c.n) await updateTask(env, ctx, SYSTEM, taskId, { status: 'review' }, { via: [...via, 'checklist_review'] });
}

// ---------------------------------------------------------------- scheduled rules (run with the background jobs)

async function claimRun(env, preset, projectId, ref) {
  const r = await env.DB.prepare('INSERT OR IGNORE INTO automation_runs (preset, project_id, ref, at) VALUES (?, ?, ?, ?)').bind(preset, projectId, ref, nowIso()).run();
  return !!(r.meta && r.meta.changes === 1);
}

/** Projects (live, not templates) with a scheduled rule switched on. */
async function projectsWith(env, preset) {
  const { results } = await env.DB.prepare(`SELECT p.id, p.owner_email, p.created_by, a.config FROM automations a JOIN projects p ON p.id = a.project_id
    WHERE a.preset = ? AND a.enabled = 1 AND p.archived_at IS NULL AND p.trashed_at IS NULL AND p.is_template = 0 LIMIT 500`).bind(preset).all();
  return results;
}

/** Every week on the chosen day (the project owner's time zone): the listed tasks, due that day, once per date. */
export async function weeklyTasks(env, ctx, now = new Date()) {
  const projects = await projectsWith(env, 'weekly_tasks');
  if (!projects.length) return 0;
  const prefs = await prefsFor(env, projects.map((p) => p.owner_email || p.created_by));
  let made = 0;
  for (const p of projects) {
    const cfg = cleanConfig('weekly_tasks', parseJson(p.config, {}), (e) => e);
    if (!cfg.tasks.length) continue;
    const day = todayIn(prefs.get(p.owner_email || p.created_by).tz, now);
    if (weekday(day) !== cfg.weekday) continue;
    if (!(await claimRun(env, 'weekly_tasks', p.id, day))) continue;
    for (const t of cfg.tasks) {
      // The assignee must still be able to see the project; otherwise the task is added without one.
      let assignee = t.assignee;
      if (assignee) {
        const ok = await projectAccess(env, { email: assignee, app: await appRoleOf(env, assignee) }, p.id).then(() => true, () => false);
        if (!ok) assignee = null;
      }
      const out = await quietly('rule weekly_tasks', () => createTask(env, ctx, SYSTEM, { project_id: p.id, title: t.title, due_date: day, assignee }, { via: ['weekly_tasks'] }), null);
      if (out) made++;
    }
  }
  return made;
}

/** On a task's start date, To do → Doing (once per task and start date: moving it back sticks). */
export async function startDoing(env, ctx, now = new Date()) {
  const projects = await projectsWith(env, 'start_doing');
  if (!projects.length) return 0;
  const today = todayIn('UTC', now);
  let moved = 0;
  for (const p of projects) {
    const { results } = await env.DB.prepare(`SELECT id, start_date FROM tasks WHERE project_id = ? AND status = 'todo' AND completed_at IS NULL AND trashed_at IS NULL
      AND start_date IS NOT NULL AND start_date <= ? AND start_date >= ? LIMIT 200`).bind(p.id, today, todayIn('UTC', new Date(now.getTime() - 7 * 86400000))).all();
    for (const t of results) {
      if (!(await claimRun(env, 'start_doing', p.id, `${t.id}:${t.start_date}`))) continue;
      const out = await quietly('rule start_doing', () => updateTask(env, ctx, SYSTEM, t.id, { status: 'doing' }, { via: ['start_doing'] }), null);
      if (out && out.changed) moved++;
    }
  }
  return moved;
}

export async function automationJobs(env, ctx, now = new Date()) {
  return {
    weekly: await quietly('weekly_tasks', () => weeklyTasks(env, ctx, now), 0),
    start: await quietly('start_doing', () => startDoing(env, ctx, now), 0),
  };
}
