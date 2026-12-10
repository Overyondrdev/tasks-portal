// Bulk edit in List and Board. Select tasks with their checkboxes (Shift+click selects a range, Ctrl/⌘+click a card
// adds it), then change them together from the bar at the bottom: assignee, due date, status, section, tags, a custom
// field, move to another project, or move to the trash. Every change can be undone from the toast (Undo), which puts
// each task back exactly as it was (POST /api/bulk/:id/undo). Escape clears the selection.
import { $, api, changed, dialog, html, icon, nameOf, raw, render, state, STATUS_LABEL, STATUSES, toast, announce } from './core.js';
import { P, loadProject } from './project.js';
import { fieldText } from './fields.js';

let anchor = null; // the last task clicked without Shift (the start of a Shift range)
let bar = null;

/** Toggle `id` (a checkbox click or Ctrl/⌘+click); with Shift, select the range from the anchor in `order`. */
export function select(id, { shift = false, order = [] } = {}) {
  if (shift && anchor && order.includes(anchor) && order.includes(id)) {
    const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y);
    for (const x of order.slice(a, b + 1)) P.selected.add(x);
  } else {
    if (P.selected.has(id)) P.selected.delete(id); else P.selected.add(id);
    anchor = id;
  }
  sync();
}
export function clearSelection() { P.selected.clear(); anchor = null; sync(); }
export const isSelected = (id) => P.selected.has(id);

/** After a selection change: checkboxes, card highlights, the bar. */
export function sync() {
  for (const id of [...P.selected]) if (!P.task(id)) P.selected.delete(id);
  document.querySelectorAll('[data-select]').forEach((cb) => { cb.checked = P.selected.has(cb.dataset.select); });
  document.querySelectorAll('[data-drag]').forEach((el) => el.classList.toggle('is-selected', P.selected.has(el.dataset.drag)));
  drawBar();
}

/** A selection checkbox for a task (List rows and Board cards). */
export function selectBox(t) {
  return html`<input type="checkbox" class="sel-box" data-select="${t.id}" ${P.selected.has(t.id) ? raw('checked') : ''} aria-label="Select “${t.title}”" />`;
}

/** Wire clicks on selection checkboxes and Ctrl/⌘/Shift-clicks on cards inside `el` (once). `order()` = visible ids in order. */
export function wireSelection(el, order) {
  if (el.dataset.selWired) return;
  el.dataset.selWired = '1';
  el.addEventListener('click', (e) => {
    const cb = e.target.closest('[data-select]');
    if (cb) { e.stopPropagation(); P.selected[cb.checked ? 'delete' : 'add'](cb.dataset.select); select(cb.dataset.select, { shift: e.shiftKey, order: order() }); return; }
    if (!(e.metaKey || e.ctrlKey || e.shiftKey) || !P.canEdit) return;
    const card = e.target.closest('[data-drag]');
    if (!card || e.target.closest('button, a, input, select, textarea')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    select(card.dataset.drag, { shift: e.shiftKey, order: order() });
  }, true);
}

function drawBar() {
  const n = P.selected.size;
  if (!n || !P.data || !P.canEdit) { if (bar) { bar.remove(); bar = null; } document.documentElement.classList.remove('bulk-on'); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'bulk-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Change the selected tasks');
    document.body.append(bar);
    bar.addEventListener('click', onClick);
    bar.addEventListener('change', onChange);
    bar.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); clearSelection(); announce('Selection cleared.'); } });
  }
  document.documentElement.classList.add('bulk-on');
  const secs = P.data.sections;
  render(bar, html`<span class="bulk-count" aria-live="polite"><b>${n}</b> selected</span>
    <button type="button" class="btn sm" data-b="assignee">${icon('user', 14)}<span>Assignee</span></button>
    <label class="sr" for="bulk-due">Due date for the selected tasks</label><input id="bulk-due" class="input sm date" type="date" data-b-due title="Due date" />
    <label class="sr" for="bulk-status">Status for the selected tasks</label><select id="bulk-status" class="input sel sm" data-b-status><option value="">Status…</option>${STATUSES.map((s) => html`<option value="${s}">${STATUS_LABEL[s]}</option>`)}</select>
    ${secs.length > 1 ? html`<label class="sr" for="bulk-sec">Section for the selected tasks</label><select id="bulk-sec" class="input sel sm" data-b-section><option value="">Section…</option>${secs.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select>` : ''}
    <button type="button" class="btn sm" data-b="more" aria-haspopup="dialog">More…</button>
    <button type="button" class="icon-btn sm" data-b="clear" aria-label="Clear the selection (Escape)" title="Clear (Esc)">${icon('x', 16)}</button>`);
}

async function apply(set, label) {
  const ids = [...P.selected];
  try {
    const r = await api('tasks/bulk', { method: 'POST', body: { ids, set } });
    for (const t of r.tasks) {
      const i = P.data.tasks.findIndex((x) => x.id === t.id);
      if (t.trashed_at || t.project_id !== P.data.project.id) { if (i >= 0) P.data.tasks.splice(i, 1); P.selected.delete(t.id); } else if (i >= 0) P.data.tasks[i] = t;
    }
    if (set.trash) P.data.tasks = P.data.tasks.filter((t) => !ids.includes(t.id) || r.failed.some((f) => f.id === t.id));
    P.rerender();
    sync();
    changed('task');
    const msg = `${label}: ${r.changed} ${r.changed === 1 ? 'task' : 'tasks'}${r.failed.length ? `. ${r.failed.length} couldn’t change (${r.failed[0].error})` : ''}.`;
    toast(msg, r.undo_id ? { action: { label: 'Undo', run: () => undo(r.undo_id) }, ms: 10000, error: !!r.failed.length && !r.changed } : { error: !!r.failed.length });
  } catch (e) { toast(e.message, { error: true }); }
}

async function undo(id) {
  try {
    const r = await api(`bulk/${id}/undo`, { method: 'POST' });
    await loadProject(P.data.project.id);
    P.rerender();
    sync();
    changed('task');
    toast(r.failed.length ? `Put back ${r.restored}; ${r.failed.length} couldn’t be (${r.failed[0].error}).` : `Put back ${r.restored} ${r.restored === 1 ? 'task' : 'tasks'}.`, { error: !!r.failed.length });
  } catch (e) { toast(e.message, { error: true }); }
}

function onChange(e) {
  const el = e.target;
  if (el.matches('[data-b-due]') && el.value) apply({ due_date: el.value }, 'Due date set');
  if (el.matches('[data-b-status]') && el.value) apply({ status: el.value }, `Status: ${STATUS_LABEL[el.value]}`);
  if (el.matches('[data-b-section]') && el.value) apply({ section_id: el.value }, 'Moved');
}

function onClick(e) {
  const b = e.target.closest('[data-b]');
  if (!b) return;
  const what = b.dataset.b;
  if (what === 'clear') { clearSelection(); return; }
  if (what === 'assignee') assigneeDialog();
  if (what === 'more') moreDialog();
}

function assigneeDialog() {
  const { el, close } = dialog({ title: `Assign ${P.selected.size} ${P.selected.size === 1 ? 'task' : 'tasks'}`, body: html`<form><div class="field"><label for="ba-who">Assign to</label>
    <input id="ba-who" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" /></div>
    <div class="dlg-foot"><button type="button" class="btn" data-none>No one</button><button type="button" class="btn" data-me>Me</button><button class="btn primary">Assign</button></div></form>` });
  const go = (email, name) => { close(); apply({ assignee: email }, email ? `Assigned to ${name || nameOf(email)}` : 'Unassigned'); };
  el.addEventListener('people:select', (e) => { if (e.detail && e.detail.email) { if (e.detail.name) state.names.set(e.detail.email, e.detail.name); go(e.detail.email, e.detail.name); } });
  el.querySelector('[data-me]').addEventListener('click', () => go(state.me.email));
  el.querySelector('[data-none]').addEventListener('click', () => go(null));
  el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const v = el.querySelector('#ba-who').value.trim().toLowerCase(); if (v.includes('@')) go(v); });
}

/** Tags, a custom field, priority, move to another project, trash. */
async function moreDialog() {
  const n = P.selected.size;
  const fields = P.data.fields || [];
  const projects = ((state.ws && state.ws.projects) || []).filter((p) => p.id !== P.data.project.id && !p.archived_at && ['edit', 'manage'].includes(p.level));
  const { el, close } = dialog({ title: `Change ${n} ${n === 1 ? 'task' : 'tasks'}`, body: html`
    <form data-f="tags" class="bulk-form"><div class="field"><label for="bt-add">Add tags</label><input id="bt-add" class="input" placeholder="e.g. social, q1" autocomplete="off" /></div>
      <div class="field"><label for="bt-rm">Remove tags</label><input id="bt-rm" class="input" placeholder="e.g. draft" autocomplete="off" /></div>
      <div class="row-end"><button class="btn sm primary">Change tags</button></div></form>
    <form data-f="priority" class="bulk-form"><div class="field"><label for="bp-pri">Priority</label><select id="bp-pri" class="input sel"><option value="none">No priority</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option></select></div>
      <div class="row-end"><button class="btn sm primary">Set priority</button></div></form>
    ${fields.length ? html`<form data-f="field" class="bulk-form"><div class="row2"><div class="field"><label for="bf-field">Field</label><select id="bf-field" class="input sel">${fields.map((f) => html`<option value="${f.id}">${f.name}</option>`)}</select></div>
      <div class="field"><label for="bf-val">Value</label><span data-val></span></div></div><div class="row-end"><button class="btn sm primary">Set field</button></div></form>` : ''}
    ${projects.length ? html`<form data-f="move" class="bulk-form"><div class="field"><label for="bm-proj">Move to project</label><select id="bm-proj" class="input sel">${projects.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></div>
      <div class="row-end"><button class="btn sm primary">Move</button></div></form>` : ''}
    <div class="bulk-form"><p class="hint">Trashed tasks can be restored from the workspace trash, or with Undo.</p><div class="row-end"><button type="button" class="btn sm danger" data-trash>Move ${n} to trash</button></div></div>` });
  const valueBox = el.querySelector('[data-val]');
  const drawValue = () => {
    if (!valueBox) return;
    const f = fields.find((x) => x.id === el.querySelector('#bf-field').value);
    const id = 'bf-val';
    if (f.type === 'select') render(valueBox, html`<select id="${id}" class="input sel"><option value="">(clear)</option>${f.options.map((o) => html`<option>${o}</option>`)}</select>`);
    else if (f.type === 'multi') render(valueBox, html`<select id="${id}" class="input sel"><option value="">(clear)</option>${f.options.map((o) => html`<option>${o}</option>`)}</select>`);
    else if (f.type === 'date') render(valueBox, html`<input id="${id}" class="input" type="date" />`);
    else if (f.type === 'number') render(valueBox, html`<input id="${id}" class="input" type="number" step="any" />`);
    else if (f.type === 'person') render(valueBox, html`<input id="${id}" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" />`);
    else render(valueBox, html`<input id="${id}" class="input" maxlength="500" />`);
  };
  drawValue();
  const fsel = el.querySelector('#bf-field');
  if (fsel) fsel.addEventListener('change', drawValue);
  const list = (s) => s.split(/[\s,]+/).map((x) => x.replace(/^#/, '').toLowerCase()).filter(Boolean);
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = e.target.dataset.f;
    if (kind === 'tags') { const add = list(el.querySelector('#bt-add').value); const rm = list(el.querySelector('#bt-rm').value); if (!add.length && !rm.length) return; close(); apply({ tags_add: add, tags_remove: rm }, 'Tags changed'); }
    if (kind === 'priority') { close(); apply({ priority: el.querySelector('#bp-pri').value }, 'Priority set'); }
    if (kind === 'field') {
      const f = fields.find((x) => x.id === el.querySelector('#bf-field').value);
      let v = el.querySelector('#bf-val').value.trim();
      if (f.type === 'multi') v = v ? [v] : null;
      close();
      apply({ fields: { [f.id]: v || null } }, `${f.name}: ${v ? fieldText(f, v, nameOf) : 'cleared'}`);
    }
    if (kind === 'move') { const pid = el.querySelector('#bm-proj').value; const name = (projects.find((p) => p.id === pid) || {}).name; close(); apply({ project_id: pid }, `Moved to ${name}`); }
  });
  el.querySelector('[data-trash]').addEventListener('click', () => { close(); apply({ trash: true }, 'Moved to the trash'); });
}

/** Escape anywhere on the page (not in a field or dialog) clears the selection. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !P.selected.size || document.querySelector('dialog[open]') || document.querySelector('.lifted') || document.querySelector('.pane')) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  clearSelection();
});

export function destroyBulk() { P.selected.clear(); anchor = null; if (bar) { bar.remove(); bar = null; } document.documentElement.classList.remove('bulk-on'); }
