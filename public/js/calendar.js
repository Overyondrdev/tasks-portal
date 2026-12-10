// Calendar: tasks on their due dates, by month or by week. Drag a task to another day to reschedule it, or from
// "No date" onto a day to schedule it (keyboard: Space, arrows move a day / a week, Space drops).
import { $, html, icon, raw, render, today } from './core.js';
import { addDays, addMonths, fromIso, startOfWeek, toIso } from './dates.js';
import { byRank } from './rank.js';
import { sortable } from './dnd.js';
import { P, applyFilters, flashFor, patchTask } from './project.js';
import { wireCards } from './board.js';

let dnd = null;
const fmtMonth = (iso) => fromIso(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtDay = (iso, o) => fromIso(iso).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });

function chip(t, editable) {
  const f = flashFor(t.id);
  return html`<div class="cal-chip${t.completed_at ? ' done' : ''}${f ? ' flash' : ''} pr-${t.priority}" data-drag="${t.id}" data-open="${t.id}" tabindex="0"
    aria-label="${t.title}${t.completed_at ? ', done' : ''}" aria-roledescription="${editable ? 'Draggable task' : 'Task'}" aria-describedby="dnd-help">
    <span class="cc-dot" aria-hidden="true"></span><span class="cc-title">${t.title}</span></div>`;
}

export function renderCalendar(el, f, { openTask, go }) {
  const sp = new URLSearchParams(location.search);
  const narrow = window.matchMedia('(max-width: 700px)').matches;
  const mode = sp.get('cal') || (narrow ? 'week' : 'month');
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('d') || '') ? sp.get('d') : today();
  const tasks = applyFilters(P.top(), f, { keepDone: true });
  const editable = P.canEdit && !P.data.project.archived_at;
  const td = today();
  let days;
  let title;
  if (mode === 'week') {
    const start = startOfWeek(anchor);
    days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    title = `${fmtDay(days[0], { month: 'short', day: 'numeric' })} – ${fmtDay(days[6], { month: 'short', day: 'numeric', year: 'numeric' })}`;
  } else {
    const first = `${anchor.slice(0, 7)}-01`;
    const start = startOfWeek(first);
    const last = toIso(new Date(Date.UTC(fromIso(first).getUTCFullYear(), fromIso(first).getUTCMonth() + 1, 0)));
    const end = addDays(startOfWeek(last), 6);
    days = [];
    for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
    title = fmtMonth(first);
  }
  const step = (n) => (mode === 'week' ? addDays(anchor, 7 * n) : addMonths(`${anchor.slice(0, 7)}-01`, n));
  const link = (patch) => { const s = new URLSearchParams(location.search); for (const [k, v] of Object.entries(patch)) s.set(k, v); s.delete('task'); return `${location.pathname}?${s}`; };
  const byDay = new Map();
  for (const t of tasks) if (t.due_date) { if (!byDay.has(t.due_date)) byDay.set(t.due_date, []); byDay.get(t.due_date).push(t); }
  const undated = tasks.filter((t) => !t.due_date && !t.completed_at).sort(byRank);
  const month = anchor.slice(0, 7);
  render(el, html`<p id="dnd-help" class="sr">Press Enter to open. ${editable ? 'Press Space to pick up; arrow keys move a day or a week; Space drops.' : ''}</p>
  <div class="cal-bar">
    <div class="cal-nav"><a class="icon-btn" href="${link({ d: step(-1) })}" data-link aria-label="Previous ${mode}">${icon('chevron-left')}</a>
      <a class="btn sm" href="${link({ d: td })}" data-link>Today</a>
      <a class="icon-btn" href="${link({ d: step(1) })}" data-link aria-label="Next ${mode}">${icon('chevron-right')}</a></div>
    <h2 class="cal-title" aria-live="polite">${title}</h2>
    <div class="seg" role="group" aria-label="Calendar range"><a href="${link({ cal: 'month' })}" data-link class="seg-btn" ${mode === 'month' ? raw('aria-current="true"') : ''}>Month</a>
      <a href="${link({ cal: 'week' })}" data-link class="seg-btn" ${mode === 'week' ? raw('aria-current="true"') : ''}>Week</a></div>
  </div>
  <div class="cal-wrap" data-cal>
    <div class="cal ${mode}">
      <div class="cal-dow" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<span>${d}</span>`)}</div>
      <div class="cal-grid">
        ${days.map((d) => {
          const list = (byDay.get(d) || []).sort((a, b) => (!!a.completed_at - !!b.completed_at) || byRank(a, b));
          return html`<div class="cal-day${d === td ? ' is-today' : ''}${mode === 'month' && d.slice(0, 7) !== month ? ' other' : ''}${d.slice(5) === '01' ? ' first' : ''}" role="group"
              aria-label="${fmtDay(d, { weekday: 'long', month: 'long', day: 'numeric' })}${list.length ? `, ${list.length} tasks` : ''}">
            <div class="cal-date"><span class="cd-dow">${fmtDay(d, { weekday: 'short' })}</span><span class="cd-num">${Number(d.slice(8))}</span>${d === td ? html`<span class="sr">today</span>` : ''}</div>
            <div class="cal-items" data-drop="${d}" data-slot>${list.map((t) => chip(t, editable))}</div>
          </div>`;
        })}
      </div>
    </div>
    <aside class="cal-undated" aria-labelledby="undated-h"><h3 id="undated-h">No date <span class="count-pill">${undated.length}</span></h3>
      <div class="cal-items" data-drop="none" data-slot>${undated.map((t) => chip(t, editable))}${undated.length ? '' : html`<p class="muted small" data-drop-end>Every open task has a date.</p>`}</div>
      ${editable && undated.length ? html`<p class="hint">Drag a task onto a day to schedule it.</p>` : ''}</aside>
  </div>`);
  if (dnd) dnd.destroy();
  if (editable) {
    dnd = sortable($('[data-cal]', el), {
      containers: '[data-drop]', items: '[data-drag]', grid: mode === 'month' ? 7 : 0,
      label: (id) => `“${(P.task(id) || {}).title || 'task'}”`,
      where: (key) => (key === 'none' ? 'No date' : fmtDay(key, { weekday: 'long', month: 'long', day: 'numeric' })),
      onDrop: ({ id, to }) => {
        const t = P.task(id);
        const due = to === 'none' ? null : to;
        if (!t || t.due_date === due) { P.rerender(); return; }
        const patch = { due_date: due };
        // Keep the task's length on the timeline: move the start date by the same number of days.
        if (t.start_date && t.due_date && due) { const len = (fromIso(t.due_date) - fromIso(t.start_date)) / 86400000; patch.start_date = addDays(due, -len); }
        else if (t.start_date && due && t.start_date > due) patch.start_date = null;
        patchTask(id, patch);
      },
    });
  }
  wireCards(el, openTask);
  const count = $('[data-count]');
  if (count) count.textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
}

export function destroyCalendar() { if (dnd) { dnd.destroy(); dnd = null; } }
