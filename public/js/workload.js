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

// ---------------------------------------------------------------- when work will really be done (owner, 31 Dec 2026)
// "The dates should be based on time and workload and the system needs to manage that correctly. If something isn't
// going to make the deadline then the system should have found that first." A person works through their open tasks
// earliest due first (undated last), at their weekly capacity spread over working days (no weekends, US federal
// holidays or the Christmas–New Year week: isWorkingDay). These are the dates work will really be done.

/** Walk working days from `today` until `points` of work are done at `perDay`; the day it's finished. Pure. */
export function finishAfter(points, { today, perDay, isWorkingDay, max = 400 }) {
  let left = Math.max(points, 0);
  let d = today;
  for (let i = 0; i < max; i++) {
    if (isWorkingDay(d)) {
      left -= perDay;
      if (left <= 1e-9) return d;
    }
    d = addDays(d, 1);
  }
  return d;
}

const order = (a, b) => (a.due_date || '9999') .localeCompare(b.due_date || '9999') || String(a.id).localeCompare(String(b.id));

/**
 * A person's queue: [{ id, due_date, points, finish, late }] in the order they'd do it. tasks: their open tasks
 * ({ id, due_date, effort }); capacity: points per week. Pure.
 */
export function schedule(tasks, { today, capacity = DEFAULT_CAPACITY, isWorkingDay }) {
  const perDay = Math.max(Number(capacity) || DEFAULT_CAPACITY, 0.5) / 5;
  let done = 0;
  return [...tasks].sort(order).map((t) => {
    done += pointsOf(t);
    const finish = finishAfter(done, { today, perDay, isWorkingDay });
    return { id: t.id, due_date: t.due_date || null, points: pointsOf(t), finish, late: !!t.due_date && finish > t.due_date };
  });
}

/**
 * When could this person finish a new piece of work (`effort` points) needed by `needed`? It goes after their work due
 * on or before that date (and anything overdue), before later and undated work. { finish, fits }. Pure.
 */
export function fitFor(tasks, { effort, needed = null, today, capacity = DEFAULT_CAPACITY, isWorkingDay }) {
  const perDay = Math.max(Number(capacity) || DEFAULT_CAPACITY, 0.5) / 5;
  const ahead = tasks.filter((t) => t.due_date && (!needed || t.due_date <= needed)).reduce((n, t) => n + pointsOf(t), 0);
  const finish = finishAfter(ahead + pointsOf({ effort }), { today, perDay, isWorkingDay });
  // start: when the work due first is done (they can start it then; its size is theirs to say).
  const start = ahead ? finishAfter(ahead, { today, perDay, isWorkingDay }) : today;
  return { finish, start, fits: !needed || finish <= needed };
}
