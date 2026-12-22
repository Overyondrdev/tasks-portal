// My Tasks: one personal home. Everything assigned to me, in every project, grouped Overdue / Today / Upcoming
// (next 7 days) / Later, with quick add at the top (natural dates: "Send the deck fri #sales !high").
import { $, api, changed, html, icon, local, nameOf, optimistic, raw, render, state, toast, today } from './core.js';
import { dueGroup, dueLabel, parseQuickAdd } from './dates.js';
import { completeBtn, dueChip, metaIcons, priorityPill, projectDot, tagChips } from './taskui.js';

let data = null;
const GROUPS = [
  { key: 'overdue', name: 'Overdue', empty: '' },
  { key: 'today', name: 'Today', empty: 'Nothing due today.' },
  { key: 'upcoming', name: 'Next 7 days', empty: 'Nothing due this week.' },
  { key: 'later', name: 'Later', empty: 'Tasks with later dates, or none, land here.' },
];

/** `prefetched`: the list fetched at boot, in parallel with the rest (first paint). A later visit shows the last copy
 * at once, then the fresh one. */
let host = null;     // the page's <main> (replaced on every navigation)
let opener = null;
/** Fetch again and redraw in place (after quick add elsewhere), keeping focus where it is. */
export async function refreshMyTasks() {
  if (!host || !document.contains(host)) return;
  data = await api('my-tasks');
  const id = document.activeElement && document.activeElement.id;
  draw(host, opener);
  if (id && document.getElementById(id)) document.getElementById(id).focus();
}

export async function renderMyTasks(main, { openTask, prefetched }) {
  host = main;
  opener = openTask;
  if (prefetched) data = prefetched;
  else if (data) { draw(main, openTask); data = await api('my-tasks'); }
  else { render(main, skeleton()); data = await api('my-tasks'); }
  if (document.contains(main)) draw(main, openTask);
}

function skeleton() {
  return html`<header class="page-head my-head"><p class="eyebrow">My tasks</p><h1 id="page-title" tabindex="-1">${greeting()}</h1></header>
  <div class="skel">${[1, 2, 3, 4, 5].map(() => html`<div class="skel-row"></div>`)}</div>`;
}
function greeting() {
  const h = new Date().getHours();
  const name = (state.me.name || nameOf(state.me.email)).split(' ')[0];
  return `${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}, ${name}`;
}

function draw(main, openTask) {
  const td = today();
  const open = data.tasks.filter((t) => !t.completed_at);
  const done = data.tasks.filter((t) => t.completed_at).sort((a, b) => (a.completed_at < b.completed_at ? 1 : -1));
  const byGroup = Object.fromEntries(GROUPS.map((g) => [g.key, []]));
  for (const t of open) byGroup[dueGroup(t.due_date, td)].push(t);
  const proj = new Map(data.projects.map((p) => [p.id, p]));
  const dueToday = byGroup.today.length;
  const overdue = byGroup.overdue.length;
  const showDone = local.get('my.showDone', false);
  const noWorkspace = !state.me.workspaces.length;
  render(main, html`
  <header class="page-head my-head">
    <div class="ph-row">
      <div class="ph-title">
        <p class="eyebrow">My tasks · ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</p>
        <h1 id="page-title" tabindex="-1">${greeting()}</h1>
        <p class="lede"><span class="y-chip ${overdue ? 'y-chip--lichen' : 'y-chip--sage'}">${noWorkspace ? 'No workspace yet' : open.length ? `${dueToday} today${overdue ? ` · ${overdue} overdue` : ''}` : 'All caught up'}</span>
          <span class="sr">${open.length} open in all.</span></p>
      </div>
      <div class="ph-actions">
        <nav class="y-seg" aria-label="My work"><a href="/my" data-link data-myview="list" aria-current="page">${icon('list', 15)}<span>List</span></a><a href="/board" data-link data-myview="board">${icon('board', 15)}<span>My board</span></a></nav>
      </div>
    </div>
    ${state.me.features && state.me.features.ai && !noWorkspace ? html`<button type="button" class="linkish small ai-btn" data-catch-up>${icon('sparkle', 14)}<span>What changed while I was away?</span></button>` : ''}
  </header>
  ${noWorkspace ? html`<div class="empty"><h2>No workspace yet</h2><p>A workspace holds your team’s projects. Make one now, or ask a colleague to add you to theirs.</p>
    <button type="button" class="btn primary" data-new-ws>${icon('plus')}<span>Create a workspace</span></button></div>` : html`
  <form class="quick-add" data-qa>
    <label for="qa-input" class="sr">Add a task for yourself</label>
    ${icon('plus', 18)}<input id="qa-input" class="qa-input" autocomplete="off" maxlength="300" placeholder="Add a task… try “Send the deck fri #sales”" aria-describedby="qa-preview" />
    <button class="btn primary sm">Add</button>
    <p id="qa-preview" class="qa-preview" aria-live="polite"></p>
  </form>
  ${startCard(data.tasks.length)}
  ${GROUPS.map((g) => {
    const list = byGroup[g.key];
    if (g.key === 'overdue' && !list.length) return '';
    return html`<section class="mt-group mt-${g.key}" aria-labelledby="g-${g.key}">
      <h2 id="g-${g.key}" class="group-h">${g.name} <span class="count-pill">${list.length}</span></h2>
      ${list.length ? html`<ul class="mt-list">${list.map((t) => row(t, proj.get(t.project_id), td))}</ul>` : html`<p class="empty-line">${g.empty}</p>`}
    </section>`;
  })}
  ${!data.tasks.length && !showStart(0) ? html`<div class="empty teach"><h2>Your day starts here</h2><p>Tasks assigned to you, in every project, show up here by date.
    Add one above, press <kbd>Q</kbd> anywhere, or open a project from the sidebar.</p></div>` : ''}
  ${done.length ? html`<section class="mt-group mt-done" aria-labelledby="g-done"><h2 id="g-done" class="group-h"><button type="button" class="linkish" data-toggle-done aria-expanded="${showDone ? 'true' : 'false'}">${icon(showDone ? 'chevron-down' : 'chevron-right', 16)}Done in the last 7 days <span class="count-pill">${done.length}</span></button></h2>
    ${showDone ? html`<ul class="mt-list">${done.map((t) => row(t, proj.get(t.project_id), td))}</ul>` : ''}</section>` : ''}`}`);
  wire(main, openTask);
}

// First run (an empty workspace): three short steps, each ticked off as it is done, until all are done or hidden.
const startKey = () => `start.hidden.${state.me.email}.${state.wsId}`;
function startSteps(taskCount) {
  const ws = state.ws;
  if (!ws) return null;
  const projects = ws.projects.filter((p) => !p.is_personal && !p.archived_at).length;
  return [
    { done: projects > 0, can: ws.can_create, title: 'Create your first project', text: 'Start from a template, such as Campaign launch: the usual steps come with their dates.', action: html`<button type="button" class="btn sm primary" data-start-project>${icon('plus', 16)}<span>New project</span></button>` },
    { done: ws.members.length > 1, can: ws.can_manage, title: 'Invite your team', text: 'Add colleagues from the Yondr directory, so you can share projects and assign them work.', action: html`<a class="btn sm" href="/w/${ws.workspace.id}/members" data-link>${icon('team', 16)}<span>Add people</span></a>` },
    { done: taskCount > 0, can: true, title: 'Add a task for yourself', text: 'Type it in the box above, or press Q anywhere. “Send the deck fri” sets the date for you.', action: '' },
  ].filter((x) => x.can);
}
function showStart(taskCount) {
  const steps = startSteps(taskCount);
  if (!steps || steps.length < 2 || steps.every((x) => x.done) || local.get(startKey(), false)) return false;
  // Only for a workspace being set up: it has no project yet, or this card was already showing when it had none.
  const seen = `start.seen.${state.me.email}.${state.wsId}`;
  const first = steps.find((x) => /project/.test(x.title));
  if (first && !first.done) { local.set(seen, true); return true; }
  return local.get(seen, false);
}
function startCard(taskCount) {
  if (!showStart(taskCount)) return '';
  const steps = startSteps(taskCount);
  const left = steps.filter((x) => !x.done).length;
  return html`<section class="start-card" aria-labelledby="start-h">
    <div class="start-head"><h2 id="start-h">Set up ${state.ws.workspace.name}</h2><span class="muted small">${left} of ${steps.length} to go</span>
      <button type="button" class="linkish small" data-start-hide>Hide</button></div>
    <ol class="start-steps">${steps.map((x, i) => html`<li class="${x.done ? 'done' : ''}">
      <span class="start-n" aria-hidden="true">${x.done ? icon('check', 14) : i + 1}</span>
      <div><h3>${x.title}${x.done ? html`<span class="sr"> (done)</span>` : ''}</h3><p>${x.text}</p></div>
      ${x.done ? '' : x.action}</li>`)}</ol>
  </section>`;
}

function row(t, p, td) {
  return html`<li class="mt-row${t.completed_at ? ' done' : ''}" data-row="${t.id}">
    ${completeBtn(t, { disabled: p && p.level === 'view' })}
    <button type="button" class="mt-title" data-open="${t.id}">${t.title}</button>
    <span class="mt-meta">${tagChips(t.tags, 2)}${metaIcons(t)}${priorityPill(t.priority)}
      ${p ? (p.is_personal ? html`<a class="proj-chip mine" href="/board" data-link>${icon('lock', 11)}<span>My board</span></a>` : html`<a class="proj-chip" href="/p/${p.id}" data-link>${projectDot(p.color)}<span>${p.name}</span></a>`) : ''}
      ${dueChip(t)}</span>
  </li>`;
}

function wire(main, openTask) {
  const form = $('[data-qa]', main);
  // [data-new-ws] is handled once for the whole app (app.js); a second listener here opened two dialogs.
  const sp = $('[data-start-project]', main);
  if (sp) sp.addEventListener('click', () => changed('new-project'));
  const sh = $('[data-start-hide]', main);
  if (sh) sh.addEventListener('click', () => { local.set(startKey(), true); draw(main, openTask); });
  if (form) {
    const input = $('#qa-input', main);
    const preview = $('#qa-preview', main);
    input.addEventListener('input', () => {
      const q = parseQuickAdd(input.value, today());
      const bits = [q.due && `Due ${dueLabel(q.due, today())}`, q.priority && `Priority ${q.priority}`, ...q.tags.map((t) => `#${t}`)].filter(Boolean);
      preview.textContent = bits.length && q.title ? `Will add “${q.title}”: ${bits.join(' · ')}` : '';
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = parseQuickAdd(input.value, today());
      if (!q.title) return;
      input.value = '';
      preview.textContent = '';
      const temp = { id: `tmp-${Date.now()}`, title: q.title, due_date: q.due, priority: q.priority || 'none', tags: q.tags, project_id: null, status: 'todo', completed_at: null, subtasks: 0, checklist: 0, comments: 0, attachments: 0 };
      try {
        await optimistic({
          apply: () => { data.tasks.unshift(temp); draw(host, openTask); $('#qa-input', host).focus(); },
          undo: () => { data.tasks = data.tasks.filter((x) => x !== temp); draw(host, openTask); },
          request: async () => {
            const t = await api('tasks', { method: 'POST', body: { title: q.title, due_date: q.due, priority: q.priority || undefined, tags: q.tags, assign_to_me: true, workspace_id: state.wsId } });
            const i = data.tasks.indexOf(temp);
            if (i >= 0) data.tasks[i] = t;
            if (!data.projects.some((p) => p.id === t.project_id)) data = await api('my-tasks');
            draw(host, openTask);
            $('#qa-input', host).focus();
            toast(`Added to My board${t.due_date ? ` for ${dueLabel(t.due_date, today()).toLowerCase()}` : ''}.`);
          },
        });
      } catch { /* toast shown */ }
    });
  }
  if (main.dataset.wired) return;
  main.dataset.wired = '1';
  main.addEventListener('click', async (e) => {
    const cu = e.target.closest('[data-catch-up]');
    if (cu) { catchUp(cu, null); return; }
    const tog = e.target.closest('[data-toggle-done]');
    if (tog) { local.set('my.showDone', !local.get('my.showDone', false)); draw(main, openTask); return; }
    const c = e.target.closest('[data-complete]');
    if (c) {
      const t = data.tasks.find((x) => x.id === c.dataset.complete);
      if (!t) return;
      const done = !t.completed_at;
      const prev = t.completed_at;
      const run = (d2) => optimistic({
        apply: () => { t.completed_at = d2 ? new Date().toISOString() : null; t.status = d2 ? 'done' : 'todo'; draw(main, openTask); },
        undo: () => { t.completed_at = prev; draw(main, openTask); },
        request: async () => { const r = await api(`tasks/${t.id}`, { method: 'PATCH', body: { status: d2 ? 'done' : 'todo' } }); if (r.next) { data.tasks.push(r.next); draw(main, openTask); } changed('task', r.task); },
      });
      try {
        await run(done);
        if (done) toast(`“${t.title}” done.`, { action: { label: 'Undo', run: () => run(false) } });
      } catch { /* shown */ }
      return;
    }
    const o = e.target.closest('[data-open]');
    if (o) openTask(o.dataset.open);
  });
}

/** Keep the list in step with changes made in the task panel. */
export function syncTask(t) {
  if (!data || !t) return false;
  const i = data.tasks.findIndex((x) => x.id === t.id);
  if (i >= 0) {
    if (t.assignee !== state.me.email || t.trashed_at) data.tasks.splice(i, 1);
    else data.tasks[i] = t;
    return true;
  }
  if (t.assignee === state.me.email && !t.trashed_at) { data.tasks.push(t); return true; }
  return false;
}
export const myTasksData = () => data;

/**
 * "What changed while I was away?": other people's changes on my tasks (or a project's) since my last visit here. A
 * few changes are just listed; more get an AI summary, marked as a draft, with the list underneath to check it.
 */
export async function catchUp(btn, projectId) {
  const key = `away.${state.me.email}.${projectId || 'my'}`;
  const since = local.get(key, new Date(Date.now() - 3 * 86400000).toISOString());
  btn.disabled = true;
  try {
    const r = await api('ai/catch-up', { method: 'POST', body: { since, ...(projectId ? { project_id: projectId } : {}) } });
    const { dialog } = await import('./core.js');
    dialog({ title: 'While you were away', body: html`<p class="hint">Since ${new Date(r.since).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.</p>
      ${r.summary ? html`<p class="ai-mark">${icon('sparkle', 14)} AI draft. Check it against the changes below.</p><ul class="ai-summary">${r.summary.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
      ${r.changes.length ? html`<details ${r.summary ? '' : raw('open')}><summary>${r.changes.length} ${r.changes.length === 1 ? 'change' : 'changes'}</summary><ul class="ai-changes">${r.changes.map((l) => html`<li>${l}</li>`)}</ul></details>` : html`<p>Nothing changed on your tasks while you were away.</p>`}` });
    local.set(key, new Date().toISOString());
  } catch (err) { toast(err.message, { error: true }); }
  if (btn.isConnected) btn.disabled = false;
}
