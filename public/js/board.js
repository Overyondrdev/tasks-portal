// Board (Kanban). Columns are the task statuses (To do, Doing, Review, Done) or the project's sections ("Board
// columns" in the project menu). Drag cards between columns and within one (mouse, touch, or the keyboard: Space,
// arrows, Space). Adding a task: the + at the bottom of a column.
import { $, html, icon, render, STATUS_LABEL, toast } from './core.js';
import { byRank } from './rank.js';
import { sortable } from './dnd.js';
import { P, addSectionHere, applyFilters, createTaskHere, flashFor, groupKey, groups, moveTask, toggleDone } from './project.js';
import { card } from './taskui.js';
import { selectBox, sync as syncSelection, wireSelection } from './bulkbar.js';

let dnd = null;

export function renderBoard(el, f, { openTask }) {
  const by = P.data.project.board_by === 'section' ? 'section' : 'status';
  const tasks = applyFilters(P.top(), f, { keepDone: by === 'status' });
  const cols = groups(by);
  const editable = P.canEdit && !P.data.project.archived_at;
  render(el, html`<p id="dnd-help" class="sr">Press Enter to open. ${editable ? 'Press Space to pick up, arrow keys to move, Space to drop. Tick a card’s box (or Ctrl/⌘+click it) to change several at once.' : ''}</p>
  <div class="board${P.selecting || P.selected.size ? ' selecting' : ''}" data-scroll data-board>
    ${cols.map((c) => {
      const list = tasks.filter((t) => groupKey(t, by) === c.key).sort(byRank);
      const hiddenDone = by === 'section' && f.done !== 'all' ? P.top().filter((t) => t.completed_at && t.section_id === c.key).length : 0;
      return html`<section class="col${by === 'status' ? ` col-${c.key}` : ''}" aria-labelledby="col-${c.key}">
        <header class="col-head"><h2 id="col-${c.key}">${c.name}</h2><span class="count-pill" aria-label="${list.length} tasks">${list.length}</span></header>
        <div class="col-body" data-drop="${c.key}" data-slot>
          ${list.map((t) => card(t, { canEdit: editable, flash: flashFor(t.id), select: editable ? selectBox(t) : null }))}
          ${list.length ? '' : html`<p class="col-empty" data-drop-end>${hiddenDone ? 'All done here' : editable ? 'Drop tasks here' : 'Nothing here'}</p>`}
        </div>
        ${hiddenDone ? html`<a class="col-done" href="${location.pathname}?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(location.search)), done: 'all' })}" data-link>${icon('check', 14)}<span>${hiddenDone} done · show</span></a>` : ''}
        ${editable ? html`<form class="col-add" data-col-add="${c.key}"><label class="sr" for="add-${c.key}">Add a task to ${c.name}</label>
          <input id="add-${c.key}" class="input" name="title" placeholder="+ Add task" autocomplete="off" maxlength="300" /></form>` : ''}
      </section>`;
    })}
    ${editable && by === 'section' ? html`<section class="col col-new"><form data-add-section><label class="sr" for="new-sec">New section</label>
      <input id="new-sec" class="input" name="name" placeholder="+ Add section" maxlength="80" autocomplete="off" /></form></section>` : ''}
  </div>`);

  if (dnd) dnd.destroy();
  if (editable) {
    dnd = sortable($('[data-board]', el), {
      containers: '[data-drop]', items: '[data-drag]',
      label: (id) => `“${(P.task(id) || {}).title || 'task'}”`,
      where: (key, i, n) => `${by === 'status' ? STATUS_LABEL[key] : (P.data.sections.find((s) => s.id === key) || {}).name}, position ${i + 1} of ${n}`,
      onDrop: ({ id, to, index }) => {
        const list = applyFilters(P.top(), f, { keepDone: by === 'status' }).filter((t) => groupKey(t, by) === to);
        moveTask(id, by, to, index, list);
      },
    });
  }

  el.querySelectorAll('[data-col-add]').forEach((form) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.querySelector('input');
    const title = input.value.trim();
    if (!title) return;
    input.value = '';
    const key = form.dataset.colAdd;
    try {
      await createTaskHere({ title, ...(by === 'status' ? { status: key } : { section_id: key }) });
      const again = $(`[data-col-add="${CSS.escape(key)}"] input`, el);
      if (again) again.focus();
    } catch { /* toast shown */ }
  }));
  const sec = $('[data-add-section]', el);
  if (sec) sec.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = sec.querySelector('input').value.trim();
    if (!name) return;
    try { await addSectionHere(name); toast('Section added.'); } catch (err) { toast(err.message, { error: true }); }
  });
  if (editable) wireSelection(el, () => cols.flatMap((c) => tasks.filter((t) => groupKey(t, by) === c.key).sort(byRank).map((t) => t.id)));
  wireCards(el, openTask);
  syncSelection();
  const count = $('[data-count]');
  if (count) count.textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
}

/** Clicks and Enter on cards open the task; the round button completes it. Shared with the calendar. */
export function wireCards(el, openTask) {
  if (el.dataset.wired) return;
  el.dataset.wired = '1';
  el.addEventListener('click', (e) => {
    const done = e.target.closest('[data-complete]');
    if (done) { e.stopPropagation(); toggleDone(done.dataset.complete); return; }
    const c = e.target.closest('[data-open]');
    if (c && !document.documentElement.classList.contains('dragging')) openTask(c.dataset.open);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const c = e.target.closest('[data-open]');
    if (c && e.target === c && !c.classList.contains('lifted')) { e.preventDefault(); openTask(c.dataset.open); }
  });
}

export function destroyBoard() { if (dnd) { dnd.destroy(); dnd = null; } }
