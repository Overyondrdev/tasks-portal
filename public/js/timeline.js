// Timeline: a simple Gantt chart. Each task is a bar from its start date to its due date (one day when it only has a
// due date). Drag a bar to move it; drag its ends to change the start or due date. Keyboard: focus a bar, then the
// arrow keys move it a day; Shift + arrows change the due date. Six weeks at a time.
// Dependencies ("waits for") are drawn as arrows from the end of the task it waits for to the start of the waiting
// task; an arrow turns red and dashed when the waiting task starts before the other is due (a clash). The same facts
// are in each bar's label for screen readers.
import { $, announce, html, icon, mayDirect, nameOf, render, today } from './core.js';
import { addDays, daysBetween, fromIso, startOfWeek } from './dates.js';
import { byRank } from './rank.js';
import { P, applyFilters, patchTask, toggleDone } from './project.js';
import { completeBtn } from './taskui.js';

const WEEKS = 6;
const fmt = (iso, o) => fromIso(iso).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });

export function renderTimeline(el, f, { openTask }) {
  const sp = new URLSearchParams(location.search);
  const td = today();
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('d') || '') ? sp.get('d') : addDays(startOfWeek(td), -7);
  const start = startOfWeek(anchor);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDays(start, i));
  const end = days[days.length - 1];
  const editable = P.canEdit && !P.data.project.archived_at;
  const tasks = applyFilters(P.top(), f, { keepDone: true });
  const order = new Map(P.data.sections.map((s, i) => [s.id, i]));
  tasks.sort((a, b) => (order.get(a.section_id) ?? 0) - (order.get(b.section_id) ?? 0) || byRank(a, b));
  const link = (d) => { const s = new URLSearchParams(location.search); s.set('d', d); s.delete('task'); return `${location.pathname}?${s}`; };
  const col = (iso) => daysBetween(start, iso) + 1; // grid column (1-based)
  const rows = [];
  let lastSec = null;
  for (const t of tasks) {
    if (t.section_id !== lastSec && P.data.sections.length > 1) { lastSec = t.section_id; rows.push({ section: (P.data.sections.find((s) => s.id === t.section_id) || {}).name || '' }); }
    rows.push({ t });
  }
  render(el, html`<p id="tl-help" class="sr">${editable ? 'Arrow keys move the task a day. Shift and arrow keys change its due date.' : ''}</p>
  <div class="cal-bar"><div class="cal-nav"><a class="icon-btn" href="${link(addDays(start, -14))}" data-link aria-label="Earlier">${icon('chevron-left')}</a>
    <a class="btn sm" href="${link(addDays(startOfWeek(td), -7))}" data-link>Today</a>
    <a class="icon-btn" href="${link(addDays(start, 14))}" data-link aria-label="Later">${icon('chevron-right')}</a></div>
    <h2 class="cal-title">${fmt(start, { month: 'short', day: 'numeric' })} – ${fmt(end, { month: 'short', day: 'numeric', year: 'numeric' })}</h2><span></span></div>
  <div class="tl-wrap" data-scroll tabindex="0" role="region" aria-label="Timeline">
    <div class="tl" data-tl data-days="${days.length}">
      <div class="tl-head"><div class="tl-name-h">Task</div>
        <div class="tl-days">${days.map((d) => html`<span class="tl-d${d === td ? ' today' : ''}${[0, 6].includes(fromIso(d).getUTCDay()) ? ' wknd' : ''}${fromIso(d).getUTCDay() === 1 ? ' mon' : ''}" title="${fmt(d, { weekday: 'short', month: 'short', day: 'numeric' })}"><small>${d === days[0] || d.slice(8) === '01' ? fmt(d, { month: 'short' }) : ''}</small>${Number(d.slice(8))}</span>`)}</div></div>
      ${rows.length ? rows.map((r) => (r.section != null ? html`<div class="tl-sec">${r.section}</div>` : bar(r.t))) : html`<p class="empty-line">No tasks match. Add dates to tasks to see them here.</p>`}
      ${days.includes(td) ? html`<div class="tl-today" aria-hidden="true"></div>` : ''}
    </div>
  </div>`);

  function bar(t) {
    const due = t.due_date;
    const s = t.start_date || due;
    let inner = html`<span class="tl-none">${editable ? 'No dates. Open the task to add them.' : 'No dates'}</span>`;
    if (due) {
      const c0 = Math.max(1, col(s));
      const c1 = Math.min(days.length, col(due));
      if (c1 >= 1 && c0 <= days.length && c1 >= c0) {
        const len = daysBetween(s, due) + 1;
        const waits = (P.data.deps || []).filter((x) => x.task_id === t.id).map((x) => (P.task(x.blocked_by) || {}).title).filter(Boolean);
        // Someone else's task (who doesn't report to me): it can't be dragged here (src/scheduling.js).
        const locked = editable && !mayDirect(t.assignee);
        const can = editable && !locked;
        inner = html`<div class="tl-bar pc-${P.data.project.color}${t.completed_at ? ' done' : ''}${t.blocked ? ' blocked' : ''}${c1 - c0 < 3 ? ' short' : ''}${locked ? ' locked' : ''}" data-bar="${t.id}" data-col="${c0} / ${c1 + 1}"
          tabindex="0" role="button" aria-describedby="tl-help"
          aria-label="${t.title}: ${fmt(s, { month: 'short', day: 'numeric' })} to ${fmt(due, { month: 'short', day: 'numeric' })}, ${len} ${len === 1 ? 'day' : 'days'}${t.completed_at ? ', done' : ''}${waits.length ? `, waits for ${waits.join(', ')}` : ''}${locked ? `, ${nameOf(t.assignee)}’s: only they or their manager can move it` : ''}"
          ${locked ? html`title="${nameOf(t.assignee)}’s task: only they or their manager can move it"` : ''}>
          ${can ? html`<span class="tl-h start" data-edge="start" aria-hidden="true"></span>` : ''}${locked ? html`<span class="tl-lock" aria-hidden="true">${icon('lock', 11)}</span>` : ''}<span class="tl-label">${t.title}</span>${can ? html`<span class="tl-h end" data-edge="end" aria-hidden="true"></span>` : ''}</div>`;
      } else inner = html`<span class="tl-none">${due < start ? `Ends ${fmt(due, { month: 'short', day: 'numeric' })} (earlier)` : `Starts ${fmt(s, { month: 'short', day: 'numeric' })} (later)`}</span>`;
    }
    return html`<div class="tl-row${t.completed_at ? ' done' : ''}"><div class="tl-name">${completeBtn(t, { disabled: !editable })}<button type="button" class="linkish tl-open" data-open="${t.id}">${t.title}</button></div>
      <div class="tl-track">${inner}</div></div>`;
  }

  const tl = $('[data-tl]', el);
  tl.style.setProperty('--days', days.length);
  requestAnimationFrame(() => drawArrows(tl));
  window.removeEventListener('resize', onResize);
  onResize = () => drawArrows(tl);
  window.addEventListener('resize', onResize);
  if (days.includes(td)) tl.style.setProperty('--today', col(td) - 1);
  const dayW = () => { const d = tl.querySelector('.tl-d'); return d ? d.getBoundingClientRect().width : 32; };
  // Pointer: move or resize.
  tl.addEventListener('pointerdown', (e) => {
    if (!editable || e.button > 0) return;
    const b = e.target.closest('[data-bar]');
    if (!b) return;
    const t = P.task(b.dataset.bar);
    if (b.classList.contains('locked')) { b.addEventListener('pointerup', () => openTask(t.id), { once: true }); return; }
    const edge = e.target.dataset.edge || 'move';
    const s0 = t.start_date || t.due_date;
    const d0 = t.due_date;
    const x0 = e.clientX;
    let delta = 0;
    let moved = false;
    b.setPointerCapture(e.pointerId);
    const c0 = col(s0);
    const c1 = col(d0);
    const onMove = (ev) => {
      const dx = ev.clientX - x0;
      if (Math.abs(dx) > 4) moved = true;
      delta = Math.round(dx / dayW());
      let a = c0;
      let z = c1;
      if (edge === 'move') { a += delta; z += delta; } else if (edge === 'start') a = Math.min(c1, c0 + delta); else z = Math.max(c0, c1 + delta);
      b.style.gridColumn = `${Math.max(1, a)} / ${Math.min(days.length, z) + 1}`;
      b.classList.add('moving');
    };
    const onUp = () => {
      b.removeEventListener('pointermove', onMove);
      b.removeEventListener('pointerup', onUp);
      b.removeEventListener('pointercancel', onUp);
      b.classList.remove('moving');
      if (!moved) { openTask(t.id); return; }
      if (!delta) { P.rerender(); return; }
      const patch = {};
      if (edge === 'move') { patch.due_date = addDays(d0, delta); if (t.start_date) patch.start_date = addDays(t.start_date, delta); }
      else if (edge === 'start') patch.start_date = addDays(s0, Math.min(delta, daysBetween(s0, d0)));
      else patch.due_date = addDays(d0, Math.max(delta, -daysBetween(s0, d0)));
      patchTask(t.id, patch);
    };
    b.addEventListener('pointermove', onMove);
    b.addEventListener('pointerup', onUp);
    b.addEventListener('pointercancel', onUp);
  });
  // Keyboard: arrows move, Shift+arrows change the due date. Saved after a short pause.
  let pending = null;
  tl.addEventListener('keydown', (e) => {
    const b = e.target.closest('[data-bar]');
    if (!b) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTask(b.dataset.bar); return; }
    if (!editable || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    if (b.classList.contains('locked')) { e.preventDefault(); announce('Only they or their manager can move this task.'); return; }
    e.preventDefault();
    const t = P.task(b.dataset.bar);
    const n = e.key === 'ArrowLeft' ? -1 : 1;
    if (e.shiftKey) {
      const nd = addDays(t.due_date, n);
      if (t.start_date && nd < t.start_date) return;
      t.due_date = nd;
    } else {
      t.due_date = addDays(t.due_date, n);
      if (t.start_date) t.start_date = addDays(t.start_date, n);
    }
    const s = t.start_date || t.due_date;
    b.style.gridColumn = `${Math.max(1, col(s))} / ${Math.min(days.length, col(t.due_date)) + 1}`;
    announce(`${fmt(s, { month: 'short', day: 'numeric' })} to ${fmt(t.due_date, { month: 'short', day: 'numeric' })}`);
    drawArrows(tl);
    clearTimeout(pending);
    const patch = { due_date: t.due_date, ...(t.start_date ? { start_date: t.start_date } : {}) };
    pending = setTimeout(() => patchTask(t.id, patch, { quiet: true }), 700);
  });
  if (!el.dataset.wired) {
    el.dataset.wired = '1';
    el.addEventListener('click', (e) => {
      const done = e.target.closest('[data-complete]');
      if (done) { toggleDone(done.dataset.complete); return; }
      const o = e.target.closest('[data-open]');
      if (o) openTask(o.dataset.open);
    });
  }
  const count = $('[data-count]');
  if (count) count.textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
}

let onResize = () => {};
const SVG = 'http://www.w3.org/2000/svg';
const svgEl = (name, attrs) => { const e = document.createElementNS(SVG, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

/** Arrows for the project's dependencies, between bars that are both on screen. */
export function drawArrows(tl) {
  if (!tl || !tl.isConnected) return;
  const old = tl.querySelector('.tl-arrows');
  if (old) old.remove();
  const deps = (P.data && P.data.deps) || [];
  const bars = new Map([...tl.querySelectorAll('[data-bar]')].map((b) => [b.dataset.bar, b]));
  const pairs = deps.filter((d) => bars.has(d.task_id) && bars.has(d.blocked_by));
  if (!pairs.length) return;
  const box = tl.getBoundingClientRect();
  const svg = svgEl('svg', { class: 'tl-arrows', width: tl.scrollWidth, height: tl.scrollHeight, 'aria-hidden': 'true', focusable: 'false' });
  const defs = svgEl('defs', {});
  for (const [id, cls] of [['tl-ah', 'ah'], ['tl-ah-late', 'ah late']]) {
    const m = svgEl('marker', { id, viewBox: '0 0 8 8', refX: '7', refY: '4', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
    m.append(svgEl('path', { d: 'M0 0 L8 4 L0 8 z', class: cls }));
    defs.append(m);
  }
  svg.append(defs);
  for (const d of pairs) {
    const a = bars.get(d.blocked_by).getBoundingClientRect();
    const b = bars.get(d.task_id).getBoundingClientRect();
    const blocker = P.task(d.blocked_by);
    const waiting = P.task(d.task_id);
    const late = blocker && waiting && !blocker.completed_at && (waiting.start_date || waiting.due_date) && blocker.due_date && (waiting.start_date || waiting.due_date) <= blocker.due_date;
    const x1 = a.right - box.left;
    const y1 = a.top + a.height / 2 - box.top;
    const x2 = b.left - box.left - 3;
    const y2 = b.top + b.height / 2 - box.top;
    const mid = y1 + (y2 > y1 ? 1 : -1) * (Math.abs(y2 - y1) / 2);
    const path = x2 - x1 >= 16
      ? `M${x1} ${y1} H${x1 + 8} V${y2} H${x2}`
      : `M${x1} ${y1} H${x1 + 8} V${mid} H${x2 - 10} V${y2} H${x2}`;
    svg.append(svgEl('path', { d: path, class: `tl-arrow${late ? ' late' : ''}`, 'marker-end': `url(#${late ? 'tl-ah-late' : 'tl-ah'})` }));
  }
  tl.append(svg);
}
