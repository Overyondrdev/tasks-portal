// A project: its header (name, views, filters, members), the data its views share, and the changes they make.
// Changes are optimistic (shown at once, rolled back with a message if the server refuses). Every 15 seconds while
// the page is visible, it asks for tasks changed since the last look, so other people's changes appear with
// "Updated by Mae just now" (presence-lite; no WebSockets).
import { mountRequestBrief } from './integrations.js';
import { $, $$, api, askText, avatar, changed, confirmDialog, dialog, html, icon, local, nameOf, optimistic, raw, render, state, toast, today, learnNames, PRIORITY_LABEL, STATUS_LABEL, PRIORITIES, STATUSES } from './core.js';
import { byRank, rankAt } from './rank.js';
import { addDays, startOfWeek } from './dates.js';
import { projectDot } from './taskui.js';
import { matchFilter, REGION_LABEL, REGIONS, VERTICAL_LABEL, VERTICALS } from './fields.js';
import { WEEKDAYS } from './rules.js';

export const VIEWS = [
  { id: 'board', label: 'Board', icon: 'board' },
  { id: 'list', label: 'List', icon: 'list' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'timeline', label: 'Timeline', icon: 'timeline' },
];
/** Tabs: the four views of the tasks, plus the project's weekly status updates. */
export const TABS = [...VIEWS, { id: 'updates', label: 'Updates', icon: 'pulse' }];

/** The open project's data and helpers. One at a time. */
export const P = {
  data: null,          // GET /api/projects/:id
  since: null,
  flashes: new Map(),  // task id → { by, until }
  poll: null,
  view: 'board',
  rerender: () => {},
  selected: new Set(), // bulk edit: the selected task ids (List and Board)
  get canEdit() { return this.data && ['edit', 'manage'].includes(this.data.project.level); },
  get canManage() { return this.data && this.data.project.level === 'manage'; },
  /** My board (the person's own board, /board): its Done column, or null on a project. */
  get board() { return this.data && this.data.board ? this.data.board : null; },
  task(id) { return this.data && this.data.tasks.find((t) => t.id === id); },
  top() { return this.data.tasks.filter((t) => !t.parent_id); },
};

export async function loadProject(id) {
  const data = await api(`projects/${id}`);
  if (!P.data || P.data.project.id !== data.project.id) P.selected.clear();
  P.data = data;
  P.since = data.server_time;
  P.flashes.clear();
  for (const p of data.people) if (p.name) state.names.set(p.email, p.name);
  return data;
}

/** My board (GET /api/board: made on the first visit). Same shape as a project, plus { board: { done_section_id } }. */
export async function loadBoard() {
  const data = await api('board');
  P.selected.clear();
  P.selecting = false;
  P.data = data;
  P.since = data.server_time;
  P.flashes.clear();
  return data;
}

/** My board's rule, mirrored for the optimistic redraw (the Worker decides): the Done column and "done" are one fact. */
function boardMirror(t, patch) {
  const done = P.board && P.board.done_section_id;
  if (!done || t.parent_id) return {};
  if ('section_id' in patch && patch.section_id !== t.section_id && !('status' in patch)) {
    if (patch.section_id === done) return { status: 'done', completed_at: new Date().toISOString() };
    if (t.section_id === done && t.completed_at) return { status: 'todo', completed_at: null };
  } else if ('status' in patch && !('section_id' in patch)) {
    if (patch.status === 'done' && t.section_id !== done) return { section_id: done };
    if (patch.status !== 'done' && t.section_id === done) { const first = P.data.sections.find((s) => s.id !== done); return first ? { section_id: first.id } : {}; }
  }
  return {};
}

/** Keep polling for other people's changes while this project is open and the page is visible. */
export function startPolling() {
  stopPolling();
  const tick = async () => {
    if (!P.data || document.hidden) return;
    try {
      const { tasks, server_time: st } = await api(`projects/${P.data.project.id}/changes?since=${encodeURIComponent(P.since)}`);
      P.since = st;
      let any = false;
      for (const t of tasks) {
        const i = P.data.tasks.findIndex((x) => x.id === t.id);
        const before = i >= 0 ? P.data.tasks[i] : null;
        if (before && before.updated_at === t.updated_at) continue;
        if (t.trashed_at) { if (i >= 0) P.data.tasks.splice(i, 1); any = true; continue; }
        if (i >= 0) P.data.tasks[i] = t; else P.data.tasks.push(t);
        if (t.updated_by && t.updated_by !== state.me.email) P.flashes.set(t.id, { by: t.updated_by, until: Date.now() + 60000 });
        any = true;
      }
      if (any) { P.rerender(); changed('project-poll'); }
    } catch (e) {
      // The project is gone (trashed, or your access changed): say so once, instead of a page that silently stops working.
      if (e && e.status === 404) { stopPolling(); toast('This project was moved to the trash, or you no longer have access to it.', { error: true, action: { label: 'My Tasks', run: () => location.assign('/my') } }); }
      /* otherwise the next tick tries again */
    }
  };
  P.poll = setInterval(tick, 15000);
  document.addEventListener('visibilitychange', onVisible);
}
function onVisible() { if (!document.hidden && P.data) setTimeout(() => P.poll && P.rerender && null, 0); }
export function stopPolling() {
  if (P.poll) clearInterval(P.poll);
  P.poll = null;
  document.removeEventListener('visibilitychange', onVisible);
}
export const flashFor = (id) => { const f = P.flashes.get(id); return f && f.until > Date.now() ? f : null; };

// ---------------------------------------------------------------- changes (optimistic)

/** Change fields of a task. */
export function patchTask(id, patch, { quiet = false } = {}) {
  const t = P.task(id);
  if (!t) return Promise.resolve();
  const before = { ...t, tags: [...t.tags] };
  const local = { ...patch };
  if ('status' in patch) local.completed_at = patch.status === 'done' ? (t.completed_at || new Date().toISOString()) : null;
  Object.assign(local, boardMirror(t, patch));
  return optimistic({
    apply: () => { Object.assign(t, local); P.rerender(); },
    undo: () => { Object.assign(t, before); P.rerender(); },
    request: async () => {
      const r = await api(`tasks/${id}`, { method: 'PATCH', body: patch });
      // A project task on My board keeps its place there (the server's section is its project's).
      const keep = t.from_project ? { section_id: t.section_id, rank: t.rank, from_project: t.from_project } : {};
      Object.assign(t, r.task, keep);
      if (r.next) { P.data.tasks.push(r.next); toast(`Next one added for ${r.next.due_date || 'later'}.`); }
      if (!quiet) P.rerender();
      changed('task');
      return r;
    },
  });
}

/** Done / not done, with Undo. */
export async function toggleDone(id) {
  const t = P.task(id);
  if (!t) return;
  const done = !t.completed_at;
  await patchTask(id, { status: done ? 'done' : 'todo' });
  if (done) toast(`“${t.title}” done.`, { action: { label: 'Undo', run: () => patchTask(id, { status: 'todo' }) } });
}

/** Move a task to `to` (a status or a section) at `index` among that group's visible tasks. */
export function moveTask(id, groupBy, to, index, list) {
  const t = P.task(id);
  if (!t) return;
  const others = list.filter((x) => x.id !== id).sort(byRank);
  const rank = rankAt(others, index);
  if (t.from_project && P.board) return placeCard(t, to, rank);
  const patch = { rank };
  if (groupBy === 'status' && t.status !== to) patch.status = to;
  if (groupBy === 'section' && t.section_id !== to) patch.section_id = to;
  const done = patch.status === 'done' || (P.board && groupBy === 'section' && to === P.board.done_section_id && to !== t.section_id && !t.completed_at);
  return patchTask(id, patch).then((r) => {
    if (done && r) toast(`“${t.title}” done.`, { action: { label: 'Undo', run: () => patchTask(id, { status: 'todo' }) } });
    return r;
  }).catch(() => {});
}

/** My board: put a project task assigned to me in a column (my view only; Done completes it, out of Done reopens it). */
function placeCard(t, to, rank) {
  const before = { ...t };
  const local = { section_id: to, rank, ...boardMirror(t, { section_id: to }) };
  const done = to === P.board.done_section_id && !t.completed_at;
  return optimistic({
    apply: () => { Object.assign(t, local); P.rerender(); },
    undo: () => { Object.assign(t, before); P.rerender(); },
    request: async () => {
      const r = await api('board/place', { method: 'PUT', body: { task_id: t.id, section_id: to, rank } });
      if (r.task) Object.assign(t, r.task);
      P.rerender();
      changed('task');
      if (done) toast(`“${t.title}” done in ${t.from_project.name}.`, { action: { label: 'Undo', run: () => placeCard(t, before.section_id, before.rank) } });
      return r;
    },
  }).catch(() => {});
}

/** Create a task in this project; the new task shows at once. */
export async function createTaskHere(fields) {
  const tempId = `tmp-${Date.now()}`;
  const temp = { id: tempId, project_id: P.data.project.id, section_id: fields.section_id || (P.data.sections[0] && P.data.sections[0].id), parent_id: null, title: fields.title,
    description: '', assignee: fields.assignee || null, start_date: fields.start_date || null, due_date: fields.due_date || null, priority: fields.priority || 'none',
    status: fields.status || 'todo', rank: 'zzzz', recurrence: null, completed_at: null, tags: fields.tags || [], subtasks: 0, subtasks_done: 0, comments: 0,
    attachments: 0, checklist: 0, checklist_done: 0, blocked: false, created_by: state.me.email, updated_at: new Date().toISOString() };
  return optimistic({
    apply: () => { P.data.tasks.push(temp); P.rerender(); },
    undo: () => { P.data.tasks = P.data.tasks.filter((x) => x.id !== tempId); P.rerender(); },
    request: async () => {
      const t = await api('tasks', { method: 'POST', body: { project_id: P.data.project.id, ...fields } });
      const i = P.data.tasks.findIndex((x) => x.id === tempId);
      if (i >= 0) P.data.tasks[i] = t; else P.data.tasks.push(t);
      P.rerender();
      changed('task');
      return t;
    },
  });
}

export async function addSectionHere(name) {
  const s = await api(`projects/${P.data.project.id}/sections`, { method: 'POST', body: { name } });
  P.data.sections.push(s);
  P.data.sections.sort(byRank);
  P.rerender();
  return s;
}

// ---------------------------------------------------------------- filters

const FILTER_KEYS = ['assignee', 'due', 'priority', 'tag', 'q', 'done'];
/** The filters in the URL. Custom fields are `cf.<field id>=<filter>` (public/js/fields.js matchFilter). */
export function readFilters() {
  const sp = new URLSearchParams(location.search);
  const f = Object.fromEntries(FILTER_KEYS.map((k) => [k, sp.get(k) || '']));
  f.cf = {};
  for (const [k, v] of sp) if (k.startsWith('cf.') && v) f.cf[k.slice(3)] = v;
  return f;
}
/** Filter a project's tasks. Completed tasks show when "Show completed" is on, or when the view always shows them
 * (`keepDone`: the status board's Done column, the calendar and the timeline). */
export function applyFilters(tasks, f, { keepDone = false } = {}) {
  const td = today();
  const q = (f.q || '').trim().toLowerCase();
  return tasks.filter((t) => {
    if (t.completed_at && !keepDone && f.done !== 'all') return false;
    if (f.assignee === 'me' && t.assignee !== state.me.email) return false;
    if (f.assignee === 'none' && t.assignee) return false;
    if (f.assignee && !['me', 'none'].includes(f.assignee) && t.assignee !== f.assignee) return false;
    if (f.due === 'overdue' && !(t.due_date && t.due_date < td && !t.completed_at)) return false;
    if (f.due === 'week' && !(t.due_date && t.due_date >= td && t.due_date <= addDays(td, 7))) return false;
    if (f.due === 'today' && t.due_date !== td) return false;
    if (f.due === 'none' && t.due_date) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (f.tag && !t.tags.includes(f.tag)) return false;
    if (q && !t.title.toLowerCase().includes(q) && !(t.description || '').toLowerCase().includes(q)) return false;
    for (const [fid, flt] of Object.entries(f.cf || {})) {
      const field = (P.data.fields || []).find((x) => x.id === fid);
      if (field && !matchFilter(field, (t.fields || {})[fid], flt, { me: state.me.email })) return false;
    }
    return true;
  });
}
export const filtersActive = (f) => FILTER_KEYS.some((k) => f[k]) || Object.keys(f.cf || {}).length > 0;

/** The filter control for one custom field (in "More"). Dates offer plain choices; numbers take ">=5". */
function fieldFilter(field, value) {
  const id = `f-cf-${field.id}`;
  const name = `cf.${field.id}`;
  const td = today();
  const opt = (v, l) => html`<option value="${v}" ${value === v ? raw('selected') : ''}>${l}</option>`;
  const has = [opt('*', `${field.name}: has a value`), opt('-', `${field.name}: empty`)];
  if (field.type === 'select' || field.type === 'multi') {
    return html`<label class="sr" for="${id}">${field.name}</label><select id="${id}" name="${name}" class="input sel${value ? ' set' : ''}">${opt('', `Any ${field.name}`)}${field.options.map((o) => opt(o, `${field.name}: ${o}`))}${has}</select>`;
  }
  if (field.type === 'person') {
    return html`<label class="sr" for="${id}">${field.name}</label><select id="${id}" name="${name}" class="input sel${value ? ' set' : ''}">${opt('', `Any ${field.name}`)}${opt('me', `${field.name}: me`)}${has}</select>`;
  }
  if (field.type === 'date') {
    return html`<label class="sr" for="${id}">${field.name}</label><select id="${id}" name="${name}" class="input sel${value ? ' set' : ''}">${opt('', `Any ${field.name}`)}${opt(`before:${td}`, `${field.name}: before today`)}${opt(`after:${td}`, `${field.name}: after today`)}${has}</select>`;
  }
  return html`<label class="sr" for="${id}">${field.name}</label><input id="${id}" name="${name}" class="input${value ? ' set' : ''}" value="${value}" placeholder="${field.name}${field.type === 'number' ? ' (e.g. >=5)' : ''}" autocomplete="off" />`;
}

/** The project header: name, view tabs, filter bar, members. Returns the element the view renders into. */
export function renderHeader(main, view, f, go) {
  const p = P.data.project;
  if (P.board) return renderBoardHeader(main, f, go);
  const people = P.data.people;
  const tags = [...new Set(P.data.tasks.flatMap((t) => t.tags))].sort();
  const assignees = [...new Set(P.data.tasks.map((t) => t.assignee).filter(Boolean))].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const qs = (patch) => { const sp = new URLSearchParams(location.search); for (const [k, v] of Object.entries(patch)) { if (v) sp.set(k, v); else sp.delete(k); } sp.delete('task'); const s = sp.toString(); return s ? `?${s}` : ''; };
  const chipHref = (patch) => `${location.pathname}${qs(patch)}`;
  const chip = (key, value, label) => html`<a class="chip" href="${chipHref({ [key]: f[key] === value ? '' : value })}" data-link ${f[key] === value ? raw('aria-current="true"') : ''}>${label}</a>`;
  render(main, html`
  <header class="page-head proj-head">
    <div class="ph-row">
      <div class="ph-title">
        <p class="eyebrow">${projectDot(p.color)} ${state.ws ? state.ws.workspace.name : 'Project'}${p.privacy === 'private' ? html` · ${icon('lock', 12)} Private` : ''}${p.privacy === 'open' ? ' · Open workflow' : ''}${p.archived_at ? ' · Archived' : ''}</p>
        <h1 id="page-title" tabindex="-1">${p.name}</h1>
      </div>
      <div class="ph-actions">
        <button type="button" class="people-btn" data-members aria-label="Members: ${people.length}">${people.slice(0, 4).map((m) => avatar(m.email, { size: 'sm' }))}${people.length > 4 ? html`<span class="y-av y-av--sm av-more">+${people.length - 4}</span>` : ''}<span class="sr">Members</span></button>
        ${P.canEdit && !p.archived_at ? html`<button type="button" class="btn primary" data-add-task>${icon('plus')}<span>Add task</span></button>` : ''}
        <div class="menu"><button type="button" class="icon-btn" data-proj-menu aria-haspopup="true" aria-expanded="false" aria-label="Project actions">${icon('more')}</button></div>
      </div>
    </div>
    ${p.privacy === 'open' && p.level === 'view' ? html`<p class="banner info">${nameOf(p.owner)}’s workflow, started from their board. <button type="button" class="btn sm primary" data-join-wf>Join to help</button></p>` : ''}
    ${p.privacy === 'open' && p.level !== 'view' ? html`<p class="hint wf-note">${p.owner === state.me.email ? 'Your workflow: anyone in the workspace can join, and you can remove people from Members.' : `${nameOf(p.owner)}’s workflow.`}</p>` : ''}
    ${p.archived_at ? html`<p class="banner warn">This project is archived. ${P.canManage ? html`<button type="button" class="linkish" data-unarchive>Restore it</button>` : 'Ask a project admin to restore it.'}</p>` : ''}
    <nav class="tabs" aria-label="Views">
      ${(p.is_personal ? VIEWS : TABS).map((v) => html`<a href="/p/${p.id}/${v.id}${v.id === 'updates' ? '' : location.search.replace(/[?&]task=[^&]+/, '')}" data-link class="tab" ${v.id === view ? raw('aria-current="page"') : ''}>${icon(v.icon, 16)}<span>${v.label}</span></a>`)}
    </nav>
    ${view === 'updates' ? '' : html`<form class="filterbar" role="search" data-filters>
      <div class="search-pill"><label class="sr" for="f-q">Filter tasks in ${p.name}</label>${icon('search', 16)}
        <input id="f-q" name="q" type="search" placeholder="Filter" value="${f.q}" autocomplete="off" /></div>
      <div class="chip-group" aria-label="Quick filters">
        ${chip('assignee', 'me', 'Mine')}${chip('due', 'week', 'This week')}${chip('due', 'overdue', 'Overdue')}
      </div>
      <details class="more-filters" ${f.priority || f.tag || (f.assignee && f.assignee !== 'me') || f.done || Object.keys(f.cf).length ? raw('open') : ''}>
        <summary class="chip">${icon('filter', 14)}<span>Filter</span></summary>
        <div class="mf-body">
          <label class="sr" for="f-assignee">Assignee</label>
          <select id="f-assignee" name="assignee" class="input sel${f.assignee && f.assignee !== 'me' ? ' set' : ''}">
            <option value="">Anyone</option><option value="me" ${f.assignee === 'me' ? raw('selected') : ''}>Me</option><option value="none" ${f.assignee === 'none' ? raw('selected') : ''}>No one</option>
            ${assignees.filter((a) => a !== state.me.email).map((a) => html`<option value="${a}" ${f.assignee === a ? raw('selected') : ''}>${nameOf(a)}</option>`)}
          </select>
          <label class="sr" for="f-priority">Priority</label>
          <select id="f-priority" name="priority" class="input sel${f.priority ? ' set' : ''}"><option value="">Any priority</option>
            ${PRIORITIES.filter((x) => x !== 'none').map((x) => html`<option value="${x}" ${f.priority === x ? raw('selected') : ''}>${PRIORITY_LABEL[x]}</option>`)}</select>
          <label class="sr" for="f-tag">Tag</label>
          <select id="f-tag" name="tag" class="input sel${f.tag ? ' set' : ''}"><option value="">Any tag</option>${tags.map((x) => html`<option value="${x}" ${f.tag === x ? raw('selected') : ''}>#${x}</option>`)}</select>
          ${(P.data.fields || []).map((fd) => fieldFilter(fd, f.cf[fd.id] || ''))}
          <label class="check"><input type="checkbox" name="done" value="all" ${f.done === 'all' ? raw('checked') : ''} /> Show completed</label>
        </div>
      </details>
      ${(view === 'board' || view === 'list') && P.canEdit && !p.archived_at ? html`<button type="button" class="chip${view === 'list' ? ' narrow-only' : ''}" data-select-mode aria-pressed="${P.selecting ? 'true' : 'false'}">${icon('check-square', 14)}<span>Select</span></button>` : ''}
      <span class="spacer"></span>
      ${filtersActive(f) ? html`<a class="linkish" href="/p/${p.id}/${view}" data-link>Clear</a>${Object.keys(f.cf).length ? '' : html`<button type="button" class="linkish" data-save-filter>Save filter</button>`}` : ''}
      <span class="result-count" aria-live="polite" data-count></span>
    </form>`}
  </header>
  <div class="view-body" data-view></div>`);
  mountRequestBrief($('.proj-head', main), p); // a project from Marketing Requests: its brief (js/integrations.js)

  const form = $('[data-filters]', main);
  let timer;
  if (form) {
    form.addEventListener('input', (e) => {
      if (e.target.name === 'q') { clearTimeout(timer); timer = setTimeout(() => go(`/p/${p.id}/${view}${qs({ q: e.target.value.trim() })}`, { replace: true, keepFocus: true }), 250); }
    });
    form.addEventListener('change', (e) => {
      const el = e.target;
      if (el.name === 'q') return;
      go(`/p/${p.id}/${view}${qs({ [el.name]: el.type === 'checkbox' ? (el.checked ? 'all' : '') : el.value.trim() })}`, { replace: true });
    });
    form.addEventListener('submit', (e) => e.preventDefault());
    const sel = $('[data-select-mode]', form);
    if (sel) sel.addEventListener('click', () => { P.selecting = !P.selecting; if (!P.selecting) P.selected.clear(); sel.setAttribute('aria-pressed', P.selecting ? 'true' : 'false'); changed('selection'); P.rerender(); });
  }
  const save = $('[data-save-filter]', main);
  if (save) save.addEventListener('click', () => saveFilterDialog({ ...f, project_id: p.id }));
  const add = $('[data-add-task]', main);
  if (add) add.addEventListener('click', () => changed('quick-add'));
  $('[data-members]', main).addEventListener('click', () => membersDialog());
  $('[data-proj-menu]', main).addEventListener('click', (e) => projectMenu(e.currentTarget, go));
  const joinBtn = $('[data-join-wf]', main);
  if (joinBtn) joinBtn.addEventListener('click', async () => {
    try { await api(`projects/${p.id}/join`, { method: 'POST' }); toast('Joined. Pick up a task, or ask how you can help.'); changed('projects'); go(location.pathname); } catch (err) { toast(err.message, { error: true }); }
  });
  const un = $('[data-unarchive]', main);
  if (un) un.addEventListener('click', async () => { await api(`projects/${p.id}/unarchive`, { method: 'POST' }); toast('Project restored.'); changed('workspace'); go(location.pathname + location.search, { replace: true }); });
  return $('[data-view]', main);
}

/** My board's header: its name, that it is private, the filter (no people: it's all yours), add task and its menu. */
function renderBoardHeader(main, f, go) {
  const qs = (patch) => { const sp = new URLSearchParams(location.search); for (const [k, v] of Object.entries(patch)) { if (v) sp.set(k, v); else sp.delete(k); } sp.delete('task'); const s = sp.toString(); return s ? `?${s}` : ''; };
  const chip = (key, value, label) => html`<a class="chip" href="/board${qs({ [key]: f[key] === value ? '' : value })}" data-link ${f[key] === value ? raw('aria-current="true"') : ''}>${label}</a>`;
  const open = P.top().filter((t) => !t.completed_at).length;
  const ext = P.top().filter((t) => t.from_project && !t.completed_at);
  const fromProjects = ext.length;
  const projectsCount = new Set(ext.map((t) => t.from_project.id)).size;
  render(main, html`
  <header class="page-head proj-head board-head">
    <div class="ph-row">
      <div class="ph-title">
        <p class="eyebrow">${icon('lock', 12)} Only you can see this board</p>
        <h1 id="page-title" tabindex="-1">My board</h1>
        <p class="lede board-lede"><span class="y-chip y-chip--sage">${open ? `${open} open` : 'All clear'}</span><span class="board-sub">Your own to-dos and everything assigned to you in projects${fromProjects ? ` (${fromProjects} from ${projectsCount} ${projectsCount === 1 ? 'project' : 'projects'})` : ''}.</span></p>
      </div>
      <div class="ph-actions">
        <nav class="y-seg" aria-label="My work"><a href="/my" data-link data-myview="list">${icon('list', 15)}<span>List</span></a><a href="/board" data-link data-myview="board" aria-current="page">${icon('board', 15)}<span>My board</span></a></nav>
        <button type="button" class="btn primary" data-add-task>${icon('plus')}<span>Add task</span></button>
        <div class="menu"><button type="button" class="icon-btn" data-board-menu aria-haspopup="true" aria-expanded="false" aria-label="Board actions">${icon('more')}</button></div>
      </div>
    </div>
    <form class="filterbar" role="search" data-filters>
      <div class="search-pill"><label class="sr" for="f-q">Filter my board</label>${icon('search', 16)}
        <input id="f-q" name="q" type="search" placeholder="Filter" value="${f.q}" autocomplete="off" /></div>
      <div class="chip-group" aria-label="Quick filters">${chip('due', 'week', 'This week')}${chip('due', 'overdue', 'Overdue')}</div>
      <span class="spacer"></span>
      ${filtersActive(f) ? html`<a class="linkish" href="/board" data-link>Clear</a>` : ''}
      <span class="result-count" aria-live="polite" data-count></span>
    </form>
  </header>
  <div class="view-body" data-view></div>`);
  const form = $('[data-filters]', main);
  let timer;
  form.addEventListener('input', (e) => {
    if (e.target.name === 'q') { clearTimeout(timer); timer = setTimeout(() => go(`/board${qs({ q: e.target.value.trim() })}`, { replace: true, keepFocus: true }), 250); }
  });
  form.addEventListener('submit', (e) => e.preventDefault());
  $('[data-add-task]', main).addEventListener('click', () => changed('quick-add'));
  $('[data-board-menu]', main).addEventListener('click', (e) => {
    const inMy = state.me.prefs.board_in_my_tasks !== false;
    popMenu(e.currentTarget, [
      { label: 'Add a column', run: async () => { const name = await askText({ title: 'Add a column', label: 'Column name', max: 80 }); if (name) { await addSectionHere(name); toast('Column added.'); } } },
      { label: inMy ? 'Stop listing these in My Tasks' : 'List these in My Tasks too', run: async () => {
        const r = await api('prefs', { method: 'PUT', body: { board_in_my_tasks: !inMy } });
        state.me.prefs = r.prefs;
        toast(inMy ? 'My Tasks no longer lists your board’s tasks.' : 'My Tasks lists your board’s tasks again, tagged “My board”.');
      } },
      { label: 'How My board works', run: () => go('/help') },
    ]);
  });
  return $('[data-view]', main);
}

export function saveFilterDialog(query) {
  const { el, close } = dialog({ title: 'Save this filter', body: html`<form data-f><div class="field"><label for="sf-name">Name</label>
    <input id="sf-name" class="input" name="name" required maxlength="60" placeholder="e.g. My overdue social" /></div>
    <p class="hint">It appears under Saved filters in the sidebar.</p>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Save</button></div></form>` });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = { ...query, text: query.q || '' };
    delete q.q;
    if (q.done === '') delete q.done;
    try {
      const f = await api('filters', { method: 'POST', body: { name: el.querySelector('#sf-name').value, query: q } });
      state.filters.push(f);
      changed('filters');
      close();
      toast('Filter saved.');
    } catch (err) { toast(err.message, { error: true }); }
  });
}

// ---------------------------------------------------------------- members and project actions

export function membersDialog() {
  const p = P.data.project;
  const list = () => html`<ul class="people-list">${P.data.people.map((m) => html`<li>${avatar(m.email)}<span class="pl-name"><b>${nameOf(m.email)}</b><small>${m.email}</small></span>
    ${P.canManage && m.role ? html`<label class="sr" for="role-${m.email}">Role for ${nameOf(m.email)}</label><select class="input sel sm" id="role-${m.email}" data-role="${m.email}">
      ${['admin', 'member', 'viewer'].map((r) => html`<option value="${r}" ${m.role === r ? raw('selected') : ''}>${r === 'viewer' ? 'Viewer' : r[0].toUpperCase() + r.slice(1)}</option>`)}<option value="">Remove</option></select>`
    : html`<span class="muted small">${m.role ? m.role[0].toUpperCase() + m.role.slice(1) : `Workspace ${m.ws_role}`}</span>`}</li>`)}</ul>`;
  const { el } = dialog({ title: `Members of ${p.name}`, body: html`
    <p class="hint">${p.privacy === 'private' ? 'Private: only these people (and workspace admins) can see it.' : 'Everyone in the workspace (except guests) can see and edit it. Add guests here.'}</p>
    <div data-list>${list()}</div>
    ${P.canManage ? html`<form class="add-person" data-add><div class="field grow"><label for="pm-email">Add someone</label>
      <input id="pm-email" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" required /></div>
      <div class="field"><label for="pm-role">Role</label><select id="pm-role" class="input sel"><option value="member">Member</option><option value="viewer">Viewer</option><option value="admin">Admin</option></select></div>
      <button class="btn primary">Add</button></form>` : ''}` });
  let pickedName = null;
  el.addEventListener('people:select', (e) => { pickedName = e.detail && e.detail.name; });
  const refresh = async () => { await loadProject(p.id); render(el.querySelector('[data-list]'), list()); P.rerender(); };
  el.addEventListener('change', async (e) => {
    const email = e.target.dataset.role;
    if (!email) return;
    try { await api(`projects/${p.id}/members`, { method: 'PUT', body: { email, role: e.target.value || null } }); await refresh(); toast('Saved.'); } catch (err) { toast(err.message, { error: true }); await refresh(); }
  });
  const form = el.querySelector('[data-add]');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = el.querySelector('#pm-email').value.trim();
    try {
      await api(`projects/${p.id}/members`, { method: 'PUT', body: { email, role: el.querySelector('#pm-role').value, name: pickedName } });
      if (pickedName) state.names.set(email.toLowerCase(), pickedName);
      el.querySelector('#pm-email').value = '';
      await refresh();
      toast(`${nameOf(email.toLowerCase())} added.`);
    } catch (err) { toast(err.message, { error: true }); }
  });
}

function projectMenu(btn, go) {
  const p = P.data.project;
  const items = [
    P.canEdit && { label: `Board columns: ${p.board_by === 'section' ? 'Sections' : 'Status'} → ${p.board_by === 'section' ? 'Status' : 'Sections'}`, run: async () => { await api(`projects/${p.id}`, { method: 'PATCH', body: { board_by: p.board_by === 'section' ? 'status' : 'section' } }); p.board_by = p.board_by === 'section' ? 'status' : 'section'; go(`/p/${p.id}/board${location.search}`, { replace: true }); } },
    P.canManage && { label: 'Project settings', run: () => settingsDialog(go) },
    !p.is_personal && { label: P.canManage ? 'Automations' : 'Automations (view)', run: async () => (await import('./rulesui.js')).automationsDialog() },
    P.canManage && !p.is_personal && { label: 'Custom fields', run: async () => (await import('./fieldsui.js')).fieldsDialog() },
    state.me.features && state.me.features.ai && { label: 'What changed while I was away?', run: async () => (await import('./mytasks.js')).catchUp(btn, p.id) },
    P.canManage && { label: 'Save as template', run: async () => { const r = await api(`projects/${p.id}/template`, { method: 'POST', body: {} }); toast(`Saved “${r.name}”. Use it from New project.`); } },
    { label: 'Copy link', run: async () => { try { await navigator.clipboard.writeText(`${location.origin}/p/${p.id}`); toast('Link copied.'); } catch { toast('Couldn’t copy the link.', { error: true }); } } },
    P.canManage && !p.archived_at && { label: 'Archive project', run: async () => { if (await confirmDialog({ title: 'Archive this project?', text: 'It leaves the sidebar and My Tasks. You can restore it from the workspace page.', yes: 'Archive' })) { await api(`projects/${p.id}/archive`, { method: 'POST' }); toast('Archived.', { action: { label: 'Undo', run: async () => { await api(`projects/${p.id}/unarchive`, { method: 'POST' }); changed('workspace'); } } }); changed('workspace'); go(`/w/${p.workspace_id}`); } } },
    P.canManage && { label: 'Move to trash', danger: true, run: async () => { if (await confirmDialog({ title: 'Move to trash?', text: 'The project and its tasks go to the workspace trash. You can restore them from there.', yes: 'Move to trash', danger: true })) { await api(`projects/${p.id}/trash`, { method: 'POST' }); toast('Moved to trash.', { action: { label: 'Undo', run: async () => { await api(`projects/${p.id}/restore`, { method: 'POST' }); changed('workspace'); } } }); changed('workspace'); go(`/w/${p.workspace_id}`); } } },
  ].filter(Boolean);
  popMenu(btn, items);
}

/** A small menu under a button (Escape or a click outside closes it; arrow keys move). */
export function popMenu(btn, items) {
  // One menu at a time; the same button again closes it (and says so: aria-expanded back to false).
  const old = document.querySelector('.menu-pop');
  if (old) { if (old.closeMenu) old.closeMenu(); else old.remove(); if (old.dataset.for === btn.dataset.menuId) return; }
  btn.dataset.menuId = btn.dataset.menuId || `m${Math.random().toString(36).slice(2)}`;
  const pop = document.createElement('div');
  pop.className = 'menu-pop';
  pop.dataset.for = btn.dataset.menuId;
  pop.setAttribute('role', 'menu');
  render(pop, html`${items.map((it, i) => html`<button type="button" role="menuitem" class="${it.danger ? 'danger' : ''}" data-i="${i}">${it.label}</button>`)}`);
  btn.parentElement.append(pop);
  btn.setAttribute('aria-expanded', 'true');
  const close = () => { pop.remove(); btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); };
  pop.closeMenu = close;
  const outside = (e) => { if (!pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('click', outside, true));
  pop.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    close();
    btn.focus();
    try { await items[Number(b.dataset.i)].run(); } catch (err) { toast(err.message, { error: true }); }
  });
  pop.addEventListener('keydown', (e) => {
    const all = $$('[role=menuitem]', pop);
    const i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(); btn.focus(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length].focus(); }
  });
  pop.querySelector('[role=menuitem]').focus();
}

function settingsDialog(go) {
  const p = P.data.project;
  const { el, close } = dialog({ title: 'Project settings', body: html`<form data-f>
    <div class="field"><label for="ps-name">Name</label><input id="ps-name" class="input" name="name" value="${p.name}" required maxlength="120" /></div>
    <div class="field"><label for="ps-desc">About</label><textarea id="ps-desc" class="input" name="description" rows="3" maxlength="4000">${p.description}</textarea></div>
    <div class="row2"><div class="field"><label for="ps-color">Colour</label><select id="ps-color" class="input sel" name="color">${['forest', 'moss', 'lichen', 'sky', 'plum', 'clay', 'sun', 'stone'].map((c) => html`<option value="${c}" ${p.color === c ? raw('selected') : ''}>${c[0].toUpperCase() + c.slice(1)}</option>`)}</select></div>
    <div class="field"><label for="ps-view">Opens in</label><select id="ps-view" class="input sel" name="default_view">${VIEWS.map((v) => html`<option value="${v.id}" ${p.default_view === v.id ? raw('selected') : ''}>${v.label}</option>`)}</select></div></div>
    <div class="row2"><div class="field"><label for="ps-vertical">Vertical</label><select id="ps-vertical" class="input sel" name="vertical"><option value="">None</option>${VERTICALS.map((v) => html`<option value="${v}" ${p.vertical === v ? raw('selected') : ''}>${VERTICAL_LABEL[v]}</option>`)}</select></div>
    <div class="field"><label for="ps-region">Region</label><select id="ps-region" class="input sel" name="region"><option value="">None</option>${REGIONS.map((v) => html`<option value="${v}" ${p.region === v ? raw('selected') : ''}>${REGION_LABEL[v]}</option>`)}</select></div></div>
    <div class="row2"><div class="field"><label for="ps-owner">Project owner</label><input id="ps-owner" class="input" type="email" name="owner" data-people placeholder="Type a name" value="${p.owner || ''}" autocomplete="off" /></div>
    <div class="field"><label for="ps-day">Status update reminder</label><select id="ps-day" class="input sel" name="status_day"><option value="">No reminder</option>${WEEKDAYS.map((d, i) => html`<option value="${i}" ${p.status_day === i ? raw('selected') : ''}>Every ${d}</option>`)}</select></div></div>
    <p class="hint">The owner gets an Inbox reminder on that day if there’s no status update yet that week.</p>
    <fieldset><legend class="label">Who can see it</legend>
      <label class="check"><input type="radio" name="privacy" value="workspace" ${p.privacy !== 'private' ? raw('checked') : ''} /> Everyone in the workspace</label>
      <label class="check"><input type="radio" name="privacy" value="private" ${p.privacy === 'private' ? raw('checked') : ''} /> Only its members (private)</label></fieldset>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Save</button></div></form>` });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  let ownerName = null;
  el.addEventListener('people:select', (e) => { ownerName = e.detail && e.detail.name; });
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    fd.owner = (fd.owner || '').trim().toLowerCase() || null;
    if (ownerName) fd.owner_name = ownerName;
    try { await api(`projects/${p.id}`, { method: 'PATCH', body: fd }); close(); toast('Saved.'); changed('workspace'); go(location.pathname + location.search, { replace: true }); } catch (err) { toast(err.message, { error: true }); }
  });
}

// ---------------------------------------------------------------- grouping helpers for the views

export function groups(groupBy) {
  if (groupBy === 'status') return STATUSES.map((s) => ({ key: s, name: STATUS_LABEL[s] }));
  return P.data.sections.map((s) => ({ key: s.id, name: s.name, section: s }));
}
export const groupKey = (t, groupBy) => (groupBy === 'status' ? t.status : t.section_id);
export const weekStart = (iso) => startOfWeek(iso);
