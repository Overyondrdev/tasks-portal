// Board (Kanban). Columns are the task statuses (To do, Doing, Review, Done) or the project's sections ("Board
// columns" in the project menu). Drag cards between columns and within one (mouse, touch, or the keyboard: Space,
// arrows, Space). Adding a task: the + at the bottom of a column.
// My board (/board) is the same board with its own columns (rename, add, move, archive from each column's menu); its
// Done column shows what's done, and a card moved there is done. It also holds the project tasks assigned to its owner
// (each with a link to its project); where they sit is the owner's own view (PUT /api/board/place).
import { $, api, askText, changed, confirmDialog, html, icon, render, STATUS_LABEL, toast } from './core.js';
import { byRank, rankBetween } from './rank.js';
import { sortable } from './dnd.js';
import { P, addSectionHere, applyFilters, createTaskHere, flashFor, groupKey, groups, moveTask, popMenu, toggleDone } from './project.js';
import { card } from './taskui.js';
import { selectBox, sync as syncSelection, wireSelection } from './bulkbar.js';

let dnd = null;

export function renderBoard(el, f, { openTask }) {
  const by = P.data.project.board_by === 'section' ? 'section' : 'status';
  const mine = !!P.board;
  const doneCol = mine ? P.board.done_section_id : null;
  const keepDone = by === 'status' || mine;
  const tasks = applyFilters(P.top(), f, { keepDone });
  const cols = groups(by);
  const editable = P.canEdit && !P.data.project.archived_at;
  render(el, html`<p id="dnd-help" class="sr">Press Enter to open. ${editable ? `Press Space to pick up, arrow keys to move, Space to drop.${mine ? ' A card moved to Done is done.' : ' Tick a card’s box (or Ctrl/⌘+click it) to change several at once.'}` : ''}</p>
  <div class="board${mine ? ' my-board' : ''}${P.selecting || P.selected.size ? ' selecting' : ''}" data-scroll data-board>
    ${cols.map((c) => {
      const list = tasks.filter((t) => groupKey(t, by) === c.key).sort(byRank);
      const hiddenDone = by === 'section' && !keepDone && f.done !== 'all' ? P.top().filter((t) => t.completed_at && t.section_id === c.key).length : 0;
      const isDone = mine && c.key === doneCol;
      return html`<section class="col${by === 'status' ? ` col-${c.key}` : ''}${isDone ? ' col-done-mine' : ''}" aria-labelledby="col-${c.key}">
        <header class="col-head"><h2 id="col-${c.key}">${c.name}</h2>${isDone ? html`<span class="sr">(cards here are done)</span>` : ''}<span class="count-pill" aria-label="${list.length} tasks">${list.length}</span>
          ${mine && editable ? html`<span class="menu"><button type="button" class="icon-btn xs" data-col-menu="${c.key}" aria-haspopup="true" aria-expanded="false" aria-label="Column actions: ${c.name}">${icon('more', 16)}</button></span>` : ''}</header>
        <div class="col-body" data-drop="${c.key}" data-slot>
          ${list.map((t) => card(t, { canEdit: editable, flash: flashFor(t.id), select: editable && !mine ? selectBox(t) : null, mine }))}
          ${list.length ? '' : html`<p class="col-empty" data-drop-end>${hiddenDone ? 'All done here' : isDone ? 'Drop a card here when it’s done' : editable ? 'Drop tasks here' : 'Nothing here'}</p>`}
        </div>
        ${hiddenDone ? html`<a class="col-done" href="${location.pathname}?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(location.search)), done: 'all' })}" data-link>${icon('check', 14)}<span>${hiddenDone} done · show</span></a>` : ''}
        ${editable && mine ? html`<button type="button" class="col-add-btn" data-col-new="${c.key}">+ Add task<span class="sr"> to ${c.name}</span></button>`
          : editable ? html`<form class="col-add" data-col-add="${c.key}"><label class="sr" for="add-${c.key}">Add a task to ${c.name}</label>
          <input id="add-${c.key}" class="input" name="title" placeholder="+ Add task" autocomplete="off" maxlength="300" /></form>` : ''}
      </section>`;
    })}
    ${editable && by === 'section' ? html`<section class="col col-new"><form data-add-section><label class="sr" for="new-sec">${mine ? 'New column' : 'New section'}</label>
      <input id="new-sec" class="input" name="name" placeholder="${mine ? '+ Add column' : '+ Add section'}" maxlength="80" autocomplete="off" /></form></section>` : ''}
  </div>`);

  if (dnd) dnd.destroy();
  if (editable) {
    dnd = sortable($('[data-board]', el), {
      containers: '[data-drop]', items: '[data-drag]',
      label: (id) => `“${(P.task(id) || {}).title || 'task'}”`,
      where: (key, i, n) => `${by === 'status' ? STATUS_LABEL[key] : (P.data.sections.find((s) => s.id === key) || {}).name}, position ${i + 1} of ${n}`,
      onDrop: ({ id, to, index }) => {
        const list = applyFilters(P.top(), f, { keepDone }).filter((t) => groupKey(t, by) === to);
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
  // My board: “+ Add task” opens the full New task dialog in that column (owner, 21 Dec 2026).
  el.querySelectorAll('[data-col-new]').forEach((b) => b.addEventListener('click', () => changed('quick-add', { sectionId: b.dataset.colNew })));
  const sec = $('[data-add-section]', el);
  if (sec) sec.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = sec.querySelector('input').value.trim();
    if (!name) return;
    try { await addSectionHere(name); toast(mine ? 'Column added.' : 'Section added.'); } catch (err) { toast(err.message, { error: true }); }
  });
  el.querySelectorAll('[data-col-menu]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); columnMenu(b); }));
  if (editable && !mine) wireSelection(el, () => cols.flatMap((c) => tasks.filter((t) => groupKey(t, by) === c.key).sort(byRank).map((t) => t.id)));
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
    if (e.target.closest('[data-jump]')) return; // a project task's project link (My board): the link goes there
    const c = e.target.closest('[data-open]');
    if (c && !document.documentElement.classList.contains('dragging')) openTask(c.dataset.open);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const c = e.target.closest('[data-open]');
    if (c && e.target === c && !c.classList.contains('lifted')) { e.preventDefault(); openTask(c.dataset.open); }
  });
}

/** My board: a column's menu. Rename, move left or right, archive (its cards move to the first other column). */
function columnMenu(btn) {
  const secs = P.data.sections;
  const i = secs.findIndex((s) => s.id === btn.dataset.colMenu);
  const s = secs[i];
  if (!s) return;
  const move = async (dir) => {
    const j = i + dir;
    const rank = dir < 0 ? rankBetween(secs[j - 1] ? secs[j - 1].rank : null, secs[j].rank) : rankBetween(secs[j].rank, secs[j + 1] ? secs[j + 1].rank : null);
    await api(`sections/${s.id}`, { method: 'PATCH', body: { rank } });
    s.rank = rank;
    secs.sort(byRank);
    P.rerender();
    const again = document.querySelector(`[data-col-menu="${CSS.escape(s.id)}"]`);
    if (again) again.focus();
  };
  popMenu(btn, [
    { label: 'Rename', run: async () => {
      const name = await askText({ title: 'Rename column', label: 'Column name', value: s.name, max: 80 });
      if (!name || name === s.name) return;
      await api(`sections/${s.id}`, { method: 'PATCH', body: { name } });
      s.name = name; P.rerender();
    } },
    i > 0 && { label: 'Move left', run: () => move(-1) },
    i < secs.length - 1 && { label: 'Move right', run: () => move(1) },
    secs.length > 1 && { label: 'Archive column', danger: true, run: async () => {
      const done = P.board && P.board.done_section_id === s.id;
      if (!(await confirmDialog({ title: `Archive “${s.name}”?`, text: `Its cards move to the first other column. Nothing is deleted.${done ? ' Moving a card to a column won’t mark it done any more.' : ''}`, yes: 'Archive' }))) return;
      const r = await api(`sections/${s.id}`, { method: 'PATCH', body: { archive: true } });
      P.data.sections = secs.filter((x) => x.id !== s.id);
      P.data.tasks.forEach((t) => { if (t.section_id === s.id) t.section_id = r.moved_to; });
      if (done) P.board.done_section_id = null;
      P.rerender();
      toast('Column archived.');
    } },
  ].filter(Boolean));
}

export function destroyBoard() { if (dnd) { dnd.destroy(); dnd = null; } }
