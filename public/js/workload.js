// Pure workload maths, shared by the Worker (GET /api/workload) and the page (redrawing after a drag) and tested in
// test/pure.test.js. A person's load in a week = the open tasks assigned to them that are due that week: a count, and
// effort points (a task without effort counts as UNSIZED_POINTS so unsized work still shows). Overdue open tasks
// count in this week: they are still work to do now. Tasks without a due date are counted apart ("no date").
import { addDays, startOfWeek } from './dates.js';

export const WEEKS = 4;
export const UNSIZED_POINTS = 1;
export const DEFAULT_CAPACITY = 10; // points per person per week, until a manager sets another

/** The weeks shown: [{ start, end }] from this week's Monday. */
export function weeksFrom(today, n = WEEKS) {
  const first = startOfWeek(today);
  return Array.from({ length: n }, (_, i) => ({ start: addDays(first, 7 * i), end: addDays(first, 7 * i + 6) }));
}

/** Which week (0…n-1) a due date falls in; overdue = 0; null when later, or no date. */
export function weekIndex(due, weeks) {
  if (!due) return null;
  if (due < weeks[0].start) return 0;
  const i = weeks.findIndex((w) => due >= w.start && due <= w.end);
  return i < 0 ? null : i;
}

export const pointsOf = (t) => (t.effort == null ? UNSIZED_POINTS : Number(t.effort) || 0);

/**
 * People's load: [{ email, weeks: [{ count, points, sized, tasks: [id] }], undated, later, capacity, over: [bool] }].
 * tasks: open top-level or sub tasks ({ id, assignee, due_date, effort, completed_at }); people: emails to show
 * (everyone with work is added); capacity: { default, people: { email: points } }.
 */
export function computeLoad(tasks, { today, people = [], capacity = {}, n = WEEKS } = {}) {
  const weeks = weeksFrom(today, n);
  const rows = new Map();
  const row = (email) => {
    if (!rows.has(email)) {
      const cap = Number((capacity.people || {})[email]) || Number(capacity.default) || DEFAULT_CAPACITY;
      rows.set(email, { email, weeks: weeks.map(() => ({ count: 0, points: 0, sized: 0, tasks: [] })), undated: 0, later: 0, capacity: cap, over: [] });
    }
    return rows.get(email);
  };
  for (const e of people) row(e);
  for (const t of tasks) {
    if (!t.assignee || t.completed_at) continue;
    const r = row(t.assignee);
    if (!t.due_date) { r.undated++; continue; }
    const i = weekIndex(t.due_date, weeks);
    if (i == null) { r.later++; continue; }
    const w = r.weeks[i];
    w.count++;
    w.points += pointsOf(t);
    if (t.effort != null) w.sized++;
    w.tasks.push(t.id);
  }
  for (const r of rows.values()) r.over = r.weeks.map((w) => w.points > r.capacity);
  return { weeks, rows: [...rows.values()] };
}

/** How full a week is, 0…1.5 (bars stop at 150 %). */
export const fill = (points, capacity) => Math.min(1.5, capacity > 0 ? points / capacity : 0);

/** Moving a task to another person's week: the new assignee, and the due date moved by whole weeks. */
export function moveTo(task, { assignee, fromWeek, toWeek }) {
  const patch = {};
  if (assignee !== task.assignee) patch.assignee = assignee;
  if (task.due_date && toWeek !== fromWeek) patch.due_date = addDays(task.due_date, 7 * (toWeek - fromWeek));
  return patch;
}
