// List: tasks grouped by section, edited in place (name, assignee, due date, priority, status). Drag the grip to
// reorder or move to another section (mouse, touch, or keyboard: focus the grip, Space, arrows, Space).
import { $, api, askText, avatar, confirmDialog, html, icon, nameOf, PRIORITIES, PRIORITY_LABEL, raw, render, state, STATUS_LABEL, STATUSES, toast } from './core.js';
import { byRank } from './rank.js';
import { sortable } from './dnd.js';
import { P, addSectionHere, applyFilters, createTaskHere, flashFor, moveTask, patchTask, popMenu, toggleDone } from './project.js';
import { completeBtn, dueChip, metaIcons, tagChips } from './taskui.js';

let dnd = null;

export function renderList(el, f, { openTask }) {
  const tasks = applyFilters(P.top(), f);
  const editable = P.canEdit && !P.data.project.archived_at;
  const sections = P.data.sections;
  const one = sections.length === 1;
  render(el, html`<p id="dnd-help" class="sr">${editable ? 'To move a task, focus its grip, press Space, use the arrow keys, then Space to drop.' : ''}</p>
  <div class="list" data-list>
    <div class="list-head" aria-hidden="true"><span></span><span>Task</span><span>Assignee</span><span>Due</span><span>Priority</span><span>Status</span></div>
    ${sections.map((s) => {
      const list = tasks.filter((t) => t.section_id === s.id).sort(byRank);
      return html`<section class="lsec" aria-labelledby="sec-${s.id}">
        <header class="lsec-head${one ? ' sr-only-head' : ''}"><h2 id="sec-${s.id}">${s.name}</h2><span class="count-pill">${list.length}</span>
          ${editable ? html`<span class="menu"><button type="button" class="icon-btn sm" data-sec-menu="${s.id}" aria-label="Section ${s.name} actions" aria-haspopup="true" aria-expanded="false">${icon('more', 16)}</button></span>` : ''}</header>
        <ul class="lrows" data-drop="${s.id}" data-slot>
          ${list.map((t) => row(t, editable))}
          ${list.length ? '' : html`<li class="lempty" data-drop-end>${editable ? 'No tasks. Add one below, or drag one here.' : 'No tasks.'}</li>`}
        </ul>
        ${editable ? html`<form class="ladd" data-add="${s.id}"><label class="sr" for="ladd-${s.id}">Add a task to ${s.name}</label>${icon('plus', 16)}
          <input id="ladd-${s.id}" class="input bare" name="title" placeholder="Add task" autocomplete="off" maxlength="300" /></form>` : ''}
      </section>`;
    })}
    ${editable ? html`<form class="ladd sec" data-add-section><label class="sr" for="lnew-sec">New section</label>${icon('plus', 16)}<input id="lnew-sec" class="input bare" name="name" placeholder="Add section" maxlength="80" autocomplete="off" /></form>` : ''}
  </div>`);

  if (dnd) dnd.destroy();
  if (editable) {
    dnd = sortable($('[data-list]', el), {
      containers: '[data-drop]', items: '[data-drag]', handle: '[data-handle]',
      label: (id) => `“${(P.task(id) || {}).title || 'task'}”`,
      where: (key, i, n) => `${(P.data.sections.find((s) => s.id === key) || {}).name}, position ${i + 1} of ${n}`,
      onDrop: ({ id, to, index }) => moveTask(id, 'section', to, index, applyFilters(P.top(), f).filter((t) => t.section_id === to)),
    });
  }
  if (!el.dataset.wired) wire(el, openTask);
  const count = $('[data-count]');
  if (count) count.textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
}

function row(t, editable) {
  const flash = flashFor(t.id);
  return html`<li class="lrow${t.completed_at ? ' done' : ''}${flash ? ' flash' : ''}" data-drag="${t.id}" data-row="${t.id}">
    ${editable ? html`<button type="button" class="grip" data-handle aria-label="Move “${t.title}”" aria-describedby="dnd-help">${icon('grip', 16)}</button>` : html`<span></span>`}
    <div class="lcell title">${completeBtn(t, { disabled: !editable })}
      ${editable ? html`<label class="sr" for="lt-${t.id}">Task name</label><input id="lt-${t.id}" class="cell-input" data-title="${t.id}" value="${t.title}" maxlength="300" />`
        : html`<span class="cell-text">${t.title}</span>`}
      <span class="lmeta">${tagChips(t.tags, 2)}${metaIcons(t)}${flash ? html`<span class="flash-note">Updated by ${nameOf(flash.by).split(' ')[0]}</span>` : ''}</span>
      <button type="button" class="icon-btn sm open" data-open="${t.id}" aria-label="Open “${t.title}”">${icon('chevron-right', 16)}</button></div>
    <div class="lcell who">${editable ? html`<button type="button" class="cell-btn" data-assign="${t.id}" aria-label="Assignee: ${t.assignee ? nameOf(t.assignee) : 'no one'}. Change">${avatar(t.assignee, { size: 'sm' })}<span>${t.assignee ? nameOf(t.assignee) : 'Assign'}</span></button>`
      : html`${avatar(t.assignee, { size: 'sm' })}<span>${t.assignee ? nameOf(t.assignee) : ''}</span>`}</div>
    <div class="lcell due">${editable ? html`<label class="sr" for="ld-${t.id}">Due date</label><input id="ld-${t.id}" type="date" class="cell-date${t.due_date && !t.completed_at && t.due_date < new Date().toISOString().slice(0, 10) ? ' overdue' : ''}" data-due="${t.id}" value="${t.due_date || ''}" />` : dueChip(t, { empty: true })}</div>
    <div class="lcell pri">${editable ? html`<label class="sr" for="lp-${t.id}">Priority</label><select id="lp-${t.id}" class="cell-sel pri-${t.priority}" data-priority="${t.id}">${PRIORITIES.map((p) => html`<option value="${p}" ${t.priority === p ? raw('selected') : ''}>${p === 'none' ? '—' : PRIORITY_LABEL[p]}</option>`)}</select>` : PRIORITY_LABEL[t.priority]}</div>
    <div class="lcell st">${editable ? html`<label class="sr" for="ls-${t.id}">Status</label><select id="ls-${t.id}" class="cell-sel st-${t.status}" data-status="${t.id}">${STATUSES.map((s) => html`<option value="${s}" ${t.status === s ? raw('selected') : ''}>${STATUS_LABEL[s]}</option>`)}</select>` : STATUS_LABEL[t.status]}</div>
  </li>`;
}

function wire(el, openTask) {
  el.dataset.wired = '1';
  el.addEventListener('click', (e) => {
    const done = e.target.closest('[data-complete]');
    if (done) { toggleDone(done.dataset.complete); return; }
    const open = e.target.closest('[data-open]');
    if (open) { openTask(open.dataset.open); return; }
    const as = e.target.closest('[data-assign]');
    if (as) { assignPopover(as); return; }
    const sm = e.target.closest('[data-sec-menu]');
    if (sm) { sectionMenu(sm); return; }
    const r = e.target.closest('[data-row]');
    if (r && !e.target.closest('input, select, button, a, label')) openTask(r.dataset.row);
  });
  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.title) { const v = t.value.trim(); if (v && v !== (P.task(t.dataset.title) || {}).title) patchTask(t.dataset.title, { title: v }); else if (!v) t.value = P.task(t.dataset.title).title; }
    if (t.dataset.due) patchTask(t.dataset.due, { due_date: t.value || null });
    if (t.dataset.priority) patchTask(t.dataset.priority, { priority: t.value });
    if (t.dataset.status) patchTask(t.dataset.status, { status: t.value });
  });
  el.addEventListener('keydown', (e) => {
    if (e.target.dataset && e.target.dataset.title && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.target.dataset && e.target.dataset.title && e.key === 'Escape') { e.target.value = P.task(e.target.dataset.title).title; e.target.blur(); }
  });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const input = form.querySelector('input');
    const v = input.value.trim();
    if (!v) return;
    input.value = '';
    try {
      if (form.dataset.addSection !== undefined) { await addSectionHere(v); toast('Section added.'); return; }
      await createTaskHere({ title: v, section_id: form.dataset.add });
      const again = $(`[data-add="${CSS.escape(form.dataset.add)}"] input`, el);
      if (again) again.focus();
    } catch { /* toast shown */ }
  });
}

/** Change the assignee with the shared directory picker (people who can't see the project are refused, with why). */
export function assignPopover(btn) {
  const id = btn.dataset.assign;
  const t = P.task(id);
  document.querySelectorAll('.assign-pop').forEach((p) => p.remove());
  const pop = document.createElement('div');
  pop.className = 'assign-pop menu-pop';
  render(pop, html`<form><label for="ap-${id}" class="label">Assign to</label>
    <input id="ap-${id}" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" />
    <div class="ap-row">${t.assignee !== state.me.email ? html`<button type="button" class="linkish" data-me>Me</button>` : ''}${t.assignee ? html`<button type="button" class="linkish" data-none>No one</button>` : ''}</div></form>`);
  btn.parentElement.append(pop);
  const input = pop.querySelector('input');
  input.focus();
  let name = null;
  const done = (email) => { pop.remove(); btn.focus(); if (email !== undefined) patchTask(id, { assignee: email, ...(name ? { assignee_name: name } : {}) }); };
  pop.addEventListener('people:select', (e) => { name = e.detail && e.detail.name; if (name) state.names.set(e.detail.email, name); done(e.detail.email); });
  pop.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (input.value.includes('@')) done(input.value.trim().toLowerCase()); });
  const me = pop.querySelector('[data-me]');
  if (me) me.addEventListener('click', () => done(state.me.email));
  const none = pop.querySelector('[data-none]');
  if (none) none.addEventListener('click', () => done(null));
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } });
  setTimeout(() => document.addEventListener('click', function out(e) { if (!pop.contains(e.target) && e.target !== btn) { pop.remove(); document.removeEventListener('click', out, true); } }, true));
}

function sectionMenu(btn) {
  const s = P.data.sections.find((x) => x.id === btn.dataset.secMenu);
  popMenu(btn, [
    { label: 'Rename', run: async () => {
      const name = await askText({ title: 'Rename section', label: 'Section name', value: s.name, max: 80 });
      if (!name) return;
      await api(`sections/${s.id}`, { method: 'PATCH', body: { name } });
      s.name = name; P.rerender();
    } },
    P.data.sections.length > 1 && { label: 'Archive section', danger: true, run: async () => {
      if (!(await confirmDialog({ title: `Archive “${s.name}”?`, text: 'Its tasks move to the first other section. Nothing is deleted.', yes: 'Archive' }))) return;
      const r = await api(`sections/${s.id}`, { method: 'PATCH', body: { archive: true } });
      P.data.sections = P.data.sections.filter((x) => x.id !== s.id);
      P.data.tasks.forEach((t) => { if (t.section_id === s.id) t.section_id = r.moved_to; });
      P.rerender();
      toast('Section archived.');
    } },
  ].filter(Boolean));
}

export function destroyList() { if (dnd) { dnd.destroy(); dnd = null; } }
