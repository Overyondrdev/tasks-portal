// Automations: ten presets with plain-language toggles per project (no rule builder). Shared by the Worker
// (src/automations.js runs them) and the page (the Automations dialog). Pure: no DOM, no imports.
//
// Rules never loop: every change a rule makes carries the chain of rules that led to it. A rule never fires when it is
// already in the chain, and a chain stops after MAX_CHAIN rules (canFire). Rules that run on a schedule claim each
// (rule, project, task or date) once, so they never repeat either.

export const MAX_CHAIN = 3;

/**
 * id, the toggle's words, a short "what happens", whether it is on for a new project, and what it needs.
 * needs: approver (a person) · followers (also tell followers) · owner (also tell the project owner)
 *        sections ([{ section_id, assignee }]) · weekly ({ weekday, tasks: [{ title, assignee? }] })
 */
export const PRESETS = [
  { id: 'review_assign', label: 'When a task moves to Review, give it to the approver', help: 'The approver becomes the assignee, so it lands in their Inbox.', on: false, needs: 'approver' },
  { id: 'subtasks_review', label: 'When all subtasks are done, move the parent task to Review', help: 'Only for tasks still in To do or Doing.', on: false },
  { id: 'checklist_review', label: 'When every checklist item is ticked, move the task to Review', help: 'Only for tasks still in To do or Doing.', on: false },
  { id: 'done_notify', label: 'When a task is done, tell the person who asked for it', help: 'The person who created it and gave it to someone else.', on: true, needs: 'followers' },
  { id: 'unblocked_notify', label: 'When blocked work can start, tell its assignee', help: 'When the last task it waited for is done.', on: true },
  { id: 'overdue_alert', label: 'When a task is overdue, alert its assignee once', help: 'Once per task and due date, in their Inbox.', on: true, needs: 'owner' },
  { id: 'start_doing', label: 'When a task’s start date comes, move it from To do to Doing', help: 'Once per start date. Move it back and it stays.', on: false },
  { id: 'section_assignee', label: 'New tasks in a section go to a set person', help: 'Only when the new task has no assignee yet.', on: false, needs: 'sections' },
  { id: 'assign_creator', label: 'New tasks with no assignee go to the person who added them', help: 'Runs after the section rule above.', on: false },
  { id: 'weekly_tasks', label: 'Every week, add these recurring tasks', help: 'On the day you choose, due that day.', on: false, needs: 'weekly' },
];
export const PRESET_IDS = PRESETS.map((p) => p.id);
export const preset = (id) => PRESETS.find((p) => p.id === id) || null;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** May `id` fire, given the chain of rules that led here? */
export function canFire(chain, id) {
  const c = Array.isArray(chain) ? chain : [];
  return !c.includes(id) && c.length < MAX_CHAIN;
}

/** A preset's config from input, cleaned (unknown keys dropped). `cleanEmail(e)` → email or null. */
export function cleanConfig(id, c, cleanEmail = (e) => e) {
  const cfg = c && typeof c === 'object' ? c : {};
  switch (id) {
    case 'review_assign': return { approver: cfg.approver ? cleanEmail(cfg.approver) || null : null };
    case 'done_notify': return { followers: !!cfg.followers };
    case 'overdue_alert': return { owner: !!cfg.owner };
    case 'section_assignee': return {
      rules: (Array.isArray(cfg.rules) ? cfg.rules : []).slice(0, 20)
        .map((r) => ({ section_id: String((r && r.section_id) || '').slice(0, 40), assignee: r && r.assignee ? cleanEmail(r.assignee) : null }))
        .filter((r) => r.section_id && r.assignee),
    };
    case 'weekly_tasks': {
      const wd = Number(cfg.weekday);
      return {
        weekday: Number.isInteger(wd) && wd >= 0 && wd <= 6 ? wd : 1,
        tasks: (Array.isArray(cfg.tasks) ? cfg.tasks : []).slice(0, 15)
          .map((t) => ({ title: String((t && t.title) || '').trim().slice(0, 300), assignee: t && t.assignee ? cleanEmail(t.assignee) : null }))
          .filter((t) => t.title),
      };
    }
    default: return {};
  }
}

/** The words for an automatic change in a task's history: "Done automatically by rule “…”". */
export const ruleName = (id) => {
  const p = preset(id);
  return p ? p.label : 'an automation';
};
