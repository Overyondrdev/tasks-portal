// Calendar: tasks on their dates, by month or by week (and, for the content calendar, as a list). Drag a task to
// another day to reschedule it, or from "No date" onto a day to schedule it (keyboard: Space, arrows move a day / a
// week, Space drops). One component, two uses:
//   renderCalendar()   a project's tasks on their due dates (the Calendar view)
//   drawCalendar()     any items on any date: the content calendar across projects (public/js/contentcal.js) uses it
import { $, html, icon, raw, render, today } from './core.js';
import { addDays, addMonths, fromIso, startOfWeek, toIso } from './dates.js';
import { byRank } from './rank.js';
import { sortable } from './dnd.js';
import { P, applyFilters, flashFor, patchTask } from './project.js';
import { wireCards } from './board.js';
import { attachHoverCards } from './hovercard.js';

let dnd = null;
const fmtMonth = (iso) => fromIso(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const fmtDay = (iso, o) => fromIso(iso).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });

/** The days a month or week view shows, and its title. */
export function calendarDays(mode, anchor) {
  if (mode === 'week') {
    const start = startOfWeek(anchor);
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    return { days, title: `${fmtDay(days[0], { month: 'short', day: 'numeric' })} – ${fmtDay(days[6], { month: 'short', day: 'numeric', year: 'numeric' })}` };
  }
  const first = `${anchor.slice(0, 7)}-01`;
  const start = startOfWeek(first);
  const last = toIso(new Date(Date.UTC(fromIso(first).getUTCFullYear(), fromIso(first).getUTCMonth() + 1, 0)));
  const end = addDays(startOfWeek(last), 6);
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return { days, title: fmtMonth(first) };
}

/**
 * Draw a calendar. items: [{ key (unique), id (task), date, title, done, cls?, bg?, label?, editable }].
 * opts: { mode: month|week|list, anchor, modes, link(patch), onDrop(key, date|null), undated?: items, extraBar?, empty? }
 */
export function drawCalendar(el, { mode, anchor, items, modes = ['month', 'week'], link, onDrop, undated = null, extraBar = '', empty = 'Nothing in these dates.', editable = false }) {
  const td = today();
  const step = (n) => (mode === 'week' ? addDays(anchor, 7 * n) : addMonths(`${anchor.slice(0, 7)}-01`, n));
  const { days, title } = calendarDays(mode === 'list' ? 'month' : mode, anchor);
  const month = anchor.slice(0, 7);
  const byDay = new Map();
  for (const t of items) if (t.date) { if (!byDay.has(t.date)) byDay.set(t.date, []); byDay.get(t.date).push(t); }
  const chip = (t) => html`<div class="cal-chip${t.done ? ' done' : ''}${t.cls ? ` ${t.cls}` : ''}" data-drag="${t.key}" data-open="${t.id}" tabindex="0"
    aria-label="${t.label || t.title}${t.done ? ', done' : ''}" aria-roledescription="${t.editable ? 'Draggable task' : 'Task'}" aria-describedby="dnd-help">
    <span class="cc-dot" aria-hidden="true" ${t.bg ? raw(`data-bg="${t.bg}"`) : ''}></span><span class="cc-title">${t.title}</span>${t.badge ? html`<span class="cc-badge">${t.badge}</span>` : ''}</div>`;
  const sorted = (list) => list.sort((a, b) => (!!a.done - !!b.done) || (a.rank && b.rank ? byRank(a, b) : a.title.localeCompare(b.title)));
  const inMonth = days.filter((d) => d.slice(0, 7) === month);
  render(el, html`<p id="dnd-help" class="sr">Press Enter to open. ${editable ? 'Press Space to pick up; arrow keys move a day or a week; Space drops.' : ''}</p>
  <div class="cal-bar">
    <div class="cal-nav"><a class="icon-btn" href="${link({ d: step(-1) })}" data-link aria-label="Previous ${mode === 'week' ? 'week' : 'month'}">${icon('chevron-left')}</a>
      <a class="btn sm" href="${link({ d: td })}" data-link>Today</a>
      <a class="icon-btn" href="${link({ d: step(1) })}" data-link aria-label="Next ${mode === 'week' ? 'week' : 'month'}">${icon('chevron-right')}</a></div>
    <h2 class="cal-title" aria-live="polite">${title}</h2>
    ${extraBar}
    <div class="seg" role="group" aria-label="Calendar range">${modes.map((m) => html`<a href="${link({ cal: m })}" data-link class="seg-btn" ${mode === m ? raw('aria-current="true"') : ''}>${m[0].toUpperCase() + m.slice(1)}</a>`)}</div>
  </div>
  ${mode === 'list' ? html`<div class="cal-list">${inMonth.filter((d) => byDay.has(d)).length ? inMonth.filter((d) => byDay.has(d)).map((d) => html`<section class="cl-day${d === td ? ' is-today' : ''}" aria-labelledby="cl-${d}">
      <h3 id="cl-${d}">${fmtDay(d, { weekday: 'long', month: 'long', day: 'numeric' })}${d === td ? html` <span class="count-pill">Today</span>` : ''}</h3>
      <div class="cal-items">${sorted(byDay.get(d)).map(chip)}</div></section>`) : html`<p class="empty-line">${empty}</p>`}</div>`
  : html`<div class="cal-wrap${undated ? '' : ' no-tray'}" data-cal>
    <div class="cal ${mode}">
      <div class="cal-dow" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<span>${d}</span>`)}</div>
      <div class="cal-grid">
        ${days.map((d) => {
          const list = sorted(byDay.get(d) || []);
          return html`<div class="cal-day${d === td ? ' is-today' : ''}${mode === 'month' && d.slice(0, 7) !== month ? ' other' : ''}${d.slice(5) === '01' ? ' first' : ''}" role="group"
              aria-label="${fmtDay(d, { weekday: 'long', month: 'long', day: 'numeric' })}${list.length ? `, ${list.length} tasks` : ''}">
            <div class="cal-date"><span class="cd-dow">${fmtDay(d, { weekday: 'short' })}</span><span class="cd-num">${Number(d.slice(8))}</span>${d === td ? html`<span class="sr">today</span>` : ''}</div>
            <div class="cal-items" data-drop="${d}" data-slot>${list.map(chip)}</div>
          </div>`;
        })}
      </div>
    </div>
    ${undated ? html`<aside class="cal-undated" aria-labelledby="undated-h"><h3 id="undated-h">No date <span class="count-pill">${undated.length}</span></h3>
      <div class="cal-items" data-drop="none" data-slot>${undated.map(chip)}${undated.length ? '' : html`<p class="muted small" data-drop-end>Every open task has a date.</p>`}</div>
      ${editable && undated.length ? html`<p class="hint">Drag a task onto a day to schedule it.</p>` : ''}</aside>` : ''}
  </div>`}`);
  if (dnd) dnd.destroy();
  dnd = null;
  const root = $('[data-cal]', el);
  if (editable && root) {
    dnd = sortable(root, {
      containers: '[data-drop]', items: '[data-drag]', grid: mode === 'month' ? 7 : 0,
      label: (key) => `“${(items.concat(undated || []).find((x) => x.key === key) || {}).title || 'task'}”`,
      where: (key) => (key === 'none' ? 'No date' : fmtDay(key, { weekday: 'long', month: 'long', day: 'numeric' })),
      onDrop: ({ id: key, to }) => {
        const it = items.concat(undated || []).find((x) => x.key === key);
        if (!it || !it.editable) { el.dispatchEvent(new CustomEvent('cal:redraw')); return; }
        onDrop(key, to === 'none' ? null : to);
      },
    });
  }
}

export function renderCalendar(el, f, { openTask }) {
  const sp = new URLSearchParams(location.search);
  const narrow = window.matchMedia('(max-width: 700px)').matches;
  const mode = sp.get('cal') === 'week' || sp.get('cal') === 'month' ? sp.get('cal') : narrow ? 'week' : 'month';
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('d') || '') ? sp.get('d') : today();
  const tasks = applyFilters(P.top(), f, { keepDone: true });
  const editable = P.canEdit && !P.data.project.archived_at;
  const link = (patch) => { const s = new URLSearchParams(location.search); for (const [k, v] of Object.entries(patch)) s.set(k, v); s.delete('task'); return `${location.pathname}?${s}`; };
  const item = (t) => ({ key: t.id, id: t.id, date: t.due_date, title: t.title, done: !!t.completed_at, rank: t.rank, editable, cls: `pr-${t.priority}${flashFor(t.id) ? ' flash' : ''}` });
  drawCalendar(el, {
    mode, anchor, link, editable,
    items: tasks.filter((t) => t.due_date).map(item),
    undated: tasks.filter((t) => !t.due_date && !t.completed_at).sort(byRank).map(item),
    onDrop: (id, due) => {
      const t = P.task(id);
      if (!t || t.due_date === due) { P.rerender(); return; }
      const patch = { due_date: due };
      // Keep the task's length on the timeline: move the start date by the same number of days.
      if (t.start_date && t.due_date && due) { const len = (fromIso(t.due_date) - fromIso(t.start_date)) / 86400000; patch.start_date = addDays(due, -len); }
      else if (t.start_date && due && t.start_date > due) patch.start_date = null;
      patchTask(id, patch);
    },
  });
  wireCards(el, openTask);
  attachHoverCards(el, (id) => { const t = P.task(id); return t ? { task: t, project: P.data.project, live: t.publish_date } : null; });
  const count = $('[data-count]');
  if (count) count.textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
}

export function destroyCalendar() { if (dnd) { dnd.destroy(); dnd = null; } }
