// Yondr Tasks: the app shell. Sign-in is checked by the Worker on every request; this page only ever shows what the
// API gives the signed-in person. One page: the sidebar, a router, keyboard shortcuts, the task panel and polling.
//   /my  /board  /inbox  /p/:id/(board|list|calendar|timeline)  /t/:id  /w/:id(/members|/trash)  /tasks?…  /filters/:id
//   /search?q=  /settings  /help  /workload  /calendar  /portfolio  /p/:id/updates
//   ?task=<id> on any of them opens that task in the panel.
import { $, api, changed, html, icon, local, modKey, nameOf, onChange, raw, render, state, toast, typing } from './js/core.js';
import { openTask, closeTask, isOpen, openId } from './js/detail.js';
import { refreshMyTasks, renderMyTasks, syncTask } from './js/mytasks.js';
import { renderInbox } from './js/inbox.js';
import { P, TABS, loadBoard, loadProject, readFilters, renderHeader, startPolling, stopPolling } from './js/project.js';
import { destroyBulk } from './js/bulkbar.js';
import { renderUpdates, renderPortfolio } from './js/updates.js';
import { renderWorkload, destroyWorkload } from './js/workloadview.js';
import { renderContentCalendar, resetContentCalendar } from './js/contentcal.js';
import { renderBoard, destroyBoard } from './js/board.js';
import { renderList, destroyList } from './js/listview.js';
import { renderCalendar, destroyCalendar } from './js/calendar.js';
import { renderTimeline } from './js/timeline.js';
import { renderWorkspace, newProjectDialog, newWorkspaceDialog } from './js/workspace.js';
import { renderSettings, renderHelp, renderTaskQuery } from './js/settings.js';
import { palette, quickAdd } from './js/palette.js';
import { startTour, tourSeen } from './js/tour.js';
import { canInstall, isInstalled, install, notifyNew, setBadge, setupPwa } from './js/pwa.js';
import { projectDot } from './js/taskui.js';

let main = $('#main');
let current = { key: null };
let myPrefetch = null;

// ---------------------------------------------------------------- boot

async function boot() {
  setupPwa();
  if (/^\/(my)?$/.test(location.pathname)) myPrefetch = api('my-tasks').catch(() => null);
  try {
    state.me = await api('me');
  } catch (e) {
    if (e.status !== 401) render(main, html`<div class="empty"><h1 id="page-title" tabindex="-1">Yondr Tasks can’t load right now</h1><p>${e.message}</p><a class="btn primary" href="/my">Try again</a></div>`);
    return;
  }
  state.names.set(state.me.email, state.me.name || nameOf(state.me.email));
  state.unread = state.me.unread;
  // The person's time zone, once, so due dates and quiet hours use their day.
  if (state.me.prefs.unset) api('prefs', { method: 'PUT', body: { tz: Intl.DateTimeFormat().resolvedOptions().timeZone } }).then((r) => { state.me.prefs = r.prefs; }).catch(() => {});
  const ws = state.me.workspaces;
  const saved = local.get(`ws.${state.me.email}`);
  state.wsId = ws.some((w) => w.id === saved) ? saved : ws[0] ? ws[0].id : null;
  await Promise.all([loadWorkspace(), api('filters').then((r) => { state.filters = r.filters; }).catch(() => {})]);
  drawShell();
  wireShell();
  await route();
  setBadge(state.unread);
  setInterval(pollUnread, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollUnread(); });
  if (!tourSeen() && location.pathname === '/my' && state.me.workspaces.length) setTimeout(startTour, 600);
}

async function loadWorkspace() {
  if (!state.wsId) { state.ws = null; return; }
  try { state.ws = await api(`workspaces/${state.wsId}`); for (const m of state.ws.members) if (m.name) state.names.set(m.email, m.name); } catch { state.ws = null; }
}

// ---------------------------------------------------------------- the shell (sidebar)

function drawShell() {
  const me = state.me;
  const projects = state.ws ? state.ws.projects.filter((p) => !p.archived_at) : [];
  const path = location.pathname;
  const cur = (href) => (path === href || path.startsWith(`${href}/`) ? 'aria-current="page"' : '');
  render($('#side'), html`
    <div class="side-brand"><a class="brand-logo" href="https://overyondrdev.com/" aria-label="Yondr Dev Portal — all portals"><img src="/brand/yondr-lichen.svg" alt="" width="104" height="25" /></a>
      <a class="brand-app" href="/my" data-link>Tasks</a>
      <button type="button" class="icon-btn on-dark close-side" data-close-side aria-label="Close menu">${icon('x')}</button></div>
    <button type="button" class="btn lichen block" data-quick-add>${icon('plus')}<span>New task</span><kbd>Q</kbd></button>
    <button type="button" class="side-search" data-search>${icon('search', 16)}<span>Search</span><kbd>${modKey} K</kbd></button>
    <nav aria-label="Main"><ul class="side-nav">
      <li><a href="/my" data-link data-nav="my" ${raw(cur('/my'))}>${icon('home')}<span>My Tasks</span></a></li>
      <li><a href="/board" data-link data-nav="board" ${raw(cur('/board'))}>${icon('board')}<span>My board</span>${icon('lock', 12)}<span class="sr"> (only you)</span></a></li>
      <li><a href="/inbox" data-link data-nav="inbox" ${raw(cur('/inbox'))}>${icon('inbox')}<span>Inbox</span>${state.unread ? html`<span class="count" aria-label="${state.unread} unread">${state.unread > 99 ? '99+' : state.unread}</span>` : ''}</a></li>
    </ul>
    ${me.workspaces.length ? html`<h2 class="side-h" data-nav-team>Team</h2><ul class="side-nav team">
      <li><a href="/calendar" data-link data-nav="calendar" ${raw(cur('/calendar'))}>${icon('calendar')}<span>Content calendar</span></a></li>
      <li><a href="/workload" data-link data-nav="workload" ${raw(cur('/workload'))}>${icon('team')}<span>Workload</span></a></li>
      <li><a href="/portfolio" data-link data-nav="portfolio" ${raw(cur('/portfolio'))}>${icon('grid')}<span>Portfolio</span></a></li>
    </ul>` : ''}
    ${me.workspaces.length ? html`<div class="side-ws">
      ${me.workspaces.length > 1 ? html`<label class="sr" for="ws-pick">Workspace</label><select id="ws-pick" class="ws-pick" data-ws>${me.workspaces.map((w) => html`<option value="${w.id}" ${w.id === state.wsId ? raw('selected') : ''}>${w.name}</option>`)}</select>`
        : html`<a href="/w/${state.wsId}" data-link class="ws-name" ${raw(cur(`/w/${state.wsId}`))}>${state.ws ? state.ws.workspace.name : ''}</a>`}
      ${me.workspaces.length > 1 ? html`<a href="/w/${state.wsId}" data-link class="ws-all">All projects and members</a>` : ''}</div>
      <h2 class="side-h" data-nav-projects>Projects</h2>
      <ul class="side-projects">${projects.filter((p) => !p.is_personal).map((p) => html`<li><a href="/p/${p.id}" data-link ${raw(cur(`/p/${p.id}`))}>${projectDot(p.color)}<span class="sp-name">${p.name}</span>${p.privacy === 'private' ? icon('lock', 12) : ''}</a></li>`)}
        ${state.ws && state.ws.can_create ? html`<li><button type="button" class="side-add" data-new-project>${icon('plus', 16)}<span>New project</span></button></li>` : ''}</ul>
      ${state.filters.length ? html`<h2 class="side-h">Saved filters</h2><ul class="side-projects">${state.filters.map((f) => html`<li><a href="/filters/${f.id}" data-link ${raw(cur(`/filters/${f.id}`))}>${icon('filter', 14)}<span class="sp-name">${f.name}</span></a></li>`)}</ul>` : ''}`
    : html`<h2 class="side-h" data-nav-projects>Projects</h2><button type="button" class="side-add" data-new-ws>${icon('plus', 16)}<span>Create a workspace</span></button>`}
    </nav>
    <div class="side-foot">
      ${canInstall() && !isInstalled() && !local.get('pwa.tip.dismissed', false) ? html`<div class="side-tip"><p>Use Tasks as a desktop app.</p><button type="button" class="btn sm lichen" data-install>Install</button><button type="button" class="linkish on-dark" data-install-later>Not now</button></div>` : ''}
      <a href="/help" data-link ${raw(cur('/help'))}>${icon('help', 16)}<span>Help</span></a>
      <a href="/settings" data-link ${raw(cur('/settings'))}>${icon('settings', 16)}<span>Settings</span></a>
      <div class="who"><span class="who-email" title="${me.email}">${me.email}</span>
        <a class="btn sm ghost-dark" href="https://auth.overyondrdev.com/logout?return=${encodeURIComponent(location.origin)}">Sign out</a></div>
    </div>`);
  const mtop = $('#mtop-unread');
  if (mtop) { mtop.textContent = state.unread ? String(state.unread) : ''; mtop.hidden = !state.unread; }
}

function wireShell() {
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0 && a.origin === location.origin) {
      e.preventDefault();
      closeSide();
      go(a.pathname + a.search);
      return;
    }
    if (e.target.closest('[data-quick-add]')) { closeSide(); changed('quick-add'); }
    else if (e.target.closest('[data-search]')) { closeSide(); palette({ go }); }
    else if (e.target.closest('[data-new-project]')) { closeSide(); newProjectDialog(go); }
    else if (e.target.closest('[data-new-ws]')) { closeSide(); newWorkspaceDialog(go); }
    else if (e.target.closest('[data-menu-btn]')) openSide();
    else if (e.target.closest('[data-close-side]') || e.target.matches('.side-scrim')) closeSide();
    else if (e.target.closest('[data-install]')) install().then(drawShell);
    else if (e.target.closest('[data-install-later]')) { local.set('pwa.tip.dismissed', true); drawShell(); }
  });
  // The directory picker says who was picked (name and team): names show as names, teams feed the workload filter.
  document.addEventListener('people:select', (e) => {
    const d = e.detail || {};
    if (d.email && d.name) api('people/seen', { method: 'POST', body: { people: [{ email: d.email, name: d.name, team: d.team || null }] } }).catch(() => {});
  });
  document.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-ws]')) return;
    state.wsId = e.target.value;
    local.set(`ws.${state.me.email}`, state.wsId);
    await loadWorkspace();
    drawShell();
    go(`/w/${state.wsId}`);
  });
  window.addEventListener('popstate', () => route({ pop: true }));
  let gPending = 0;
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!document.querySelector('dialog[open]')) palette({ go }); return; }
    if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || document.querySelector('.lifted')) return;
    if (e.key === 'q' || e.key === 'Q') { e.preventDefault(); changed('quick-add'); }
    else if (e.key === '/') { const f = $('#f-q'); e.preventDefault(); if (f) f.focus(); else palette({ go }); }
    else if (e.key === '?') { e.preventDefault(); go('/help'); }
    else if (e.key === 'g') gPending = Date.now();
    else if (Date.now() - gPending < 1200 && (e.key === 'i' || e.key === 'm' || e.key === 'b')) { gPending = 0; go({ i: '/inbox', m: '/my', b: '/board' }[e.key]); }
  });
}
function openSide() {
  document.documentElement.classList.add('side-open');
  $('[data-menu-btn]').setAttribute('aria-expanded', 'true');
  const first = $('#side a, #side button');
  if (first) first.focus();
}
function closeSide() {
  if (!document.documentElement.classList.contains('side-open')) return;
  document.documentElement.classList.remove('side-open');
  $('[data-menu-btn]').setAttribute('aria-expanded', 'false');
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.documentElement.classList.contains('side-open')) { closeSide(); $('[data-menu-btn]').focus(); } });

// ---------------------------------------------------------------- router

export function go(path, { replace = false, keepFocus = false } = {}) {
  window.dispatchEvent(new Event('tasks:navigate'));
  if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  return route({ keepFocus });
}

function taskParam() { return new URLSearchParams(location.search).get('task'); }
function withoutTask(href = location.pathname + location.search) {
  const u = new URL(href, location.origin);
  u.searchParams.delete('task');
  return u.pathname + (u.search || '');
}

/** Open a task in the panel over the current page (Back closes it). */
function showTask(id) {
  const u = new URL(location.href);
  if (u.searchParams.get('task') !== id) { u.searchParams.set('task', id); history.pushState(null, '', u.pathname + u.search); }
  openTask(id, { onClose: () => { if (taskParam()) history.pushState(null, '', withoutTask()); } });
}

const TEAM_PAGES = ['/workload', '/calendar', '/portfolio'];
/** Ask the server again who I am and what I can open (after something disappeared), and redraw the sidebar. */
async function refreshMe() {
  try {
    const me = await api('me');
    state.me = me;
    state.unread = me.unread;
    if (!me.workspaces.some((w) => w.id === state.wsId)) state.wsId = me.workspaces[0] ? me.workspaces[0].id : null;
    await loadWorkspace();
    drawShell();
  } catch { /* offline or signed out: api() handled it */ }
}

async function route({ pop = false, keepFocus = false, retried = false } = {}) {
  const path = location.pathname;
  const key = withoutTask();
  const task = taskParam();
  // Only the task panel changed (Back/Forward or a click on a card): leave the page as it is.
  if (key === current.key && pop) {
    if (task && task !== openId()) openTask(task, { onClose: () => { if (taskParam()) history.pushState(null, '', withoutTask()); } });
    if (!task && isOpen()) closeTask({ silent: true });
    return;
  }
  if (path === '/' || path === '/index.html') { history.replaceState(null, '', '/my'); return route(); }
  const t = path.match(/^\/t\/([\w-]+)$/);
  if (t) return openFromLink(t[1]);
  if (isOpen() && (!task || task !== openId())) closeTask({ silent: true });
  current = { key };
  teardown();
  drawShell();
  const ctx = { openTask: showTask, go };
  try {
    if (path === '/my') await renderMyTasks(main, { ...ctx, prefetched: myPrefetch && (await myPrefetch) });
    else if (path === '/board') await routeProject(path, ctx, keepFocus, { board: true });
    else if (path === '/inbox') await renderInbox(main, ctx);
    else if (path === '/settings') renderSettings(main);
    else if (path === '/help') renderHelp(main);
    else if (path === '/workload') await renderWorkload(main, ctx);
    else if (path === '/calendar') await renderContentCalendar(main, ctx);
    else if (path === '/portfolio') await renderPortfolio(main);
    else if (path === '/tasks') {
      const q = Object.fromEntries(new URLSearchParams(location.search));
      delete q.task;
      const title = q.due === 'overdue' ? 'Overdue tasks' : q.due === 'week' ? (q.assignee === 'me' ? 'My tasks due this week' : 'Due this week') : q.assignee === 'me' ? 'Assigned to me' : 'Tasks';
      await renderTaskQuery(main, { ...ctx, title, query: q });
    } else if (path === '/search') {
      const q = new URLSearchParams(location.search).get('q') || '';
      await renderTaskQuery(main, { ...ctx, title: `Search: ${q}`, query: { text: q, done: 'all' } });
    } else if (path.startsWith('/filters/')) {
      const f = state.filters.find((x) => x.id === path.split('/')[2]);
      if (!f) throw Object.assign(new Error('That filter no longer exists.'), { status: 404 });
      await renderTaskQuery(main, { ...ctx, title: f.name, query: f.query, filterId: f.id });
    } else if (path.startsWith('/w/')) {
      const [, , id, tab] = path.split('/');
      if (id !== state.wsId && state.me.workspaces.some((w) => w.id === id)) { state.wsId = id; local.set(`ws.${state.me.email}`, id); await loadWorkspace(); drawShell(); }
      await renderWorkspace(main, id, tab || '', ctx);
    } else if (path.startsWith('/p/')) await routeProject(path, ctx, keepFocus);
    else notFoundPage();
  } catch (e) {
    if (e.status === 401) return;
    // Gone or moved (trashed, your access changed, or the workspace was replaced): refresh what the sidebar knows, and
    // retry a team page once in the workspace you now have, so no link is left pointing at nothing.
    if (e.status === 404 && !retried) {
      const before = state.wsId;
      await refreshMe();
      if (TEAM_PAGES.includes(path) && state.wsId && state.wsId !== before) return route({ keepFocus, retried: true });
    }
    render(main, html`<div class="empty"><h1 id="page-title" tabindex="-1">${e.status === 404 ? 'This isn’t here any more' : 'Something went wrong'}</h1>
      <p>${e.status === 404 ? 'It may have been moved to the trash, or you no longer have access. The sidebar shows what you can open now.' : e.message || ''}</p>
      <a class="btn primary" href="/my" data-link>Go to My Tasks</a></div>`);
  }
  myPrefetch = null;
  if (task && task !== openId()) openTask(task, { onClose: () => { if (taskParam()) history.pushState(null, '', withoutTask()); } });
  if (!keepFocus) {
    const h = $('#page-title');
    if (h && !task) h.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  const h1 = $('#page-title');
  document.title = `${h1 ? h1.textContent.trim() : 'Yondr Tasks'} · Yondr Tasks`;
}

/** A project's page, or My board (`board`: /board, the person's own board; the same views code, its own header). */
async function routeProject(path, ctx, keepFocus, { board = false } = {}) {
  let [, , id, viewSeg] = path.split('/');
  // My board lives at /board, never at /p/<its id>.
  if (!board && state.me.board_id && id === state.me.board_id) { history.replaceState(null, '', `/board${location.search}`); return routeProject('/board', ctx, keepFocus, { board: true }); }
  if (board) { id = state.me.board_id || (P.data && P.data.project.is_personal ? P.data.project.id : null); viewSeg = 'board'; }
  const same = id && P.data && P.data.project.id === id;
  if (!same) {
    render(main, html`<div class="boot"><div class="spinner" role="status" aria-label="${board ? 'Loading your board' : 'Loading the project'}"></div></div>`);
    if (board) { await loadBoard(); state.me.board_id = P.data.project.id; id = P.data.project.id; } else await loadProject(id);
    if (P.data.project.workspace_id !== state.wsId && state.me.workspaces.some((w) => w.id === P.data.project.workspace_id)) {
      state.wsId = P.data.project.workspace_id;
      local.set(`ws.${state.me.email}`, state.wsId);
      await loadWorkspace();
      drawShell();
    }
  }
  const view = TABS.some((v) => v.id === viewSeg) && !(viewSeg === 'updates' && P.data.project.is_personal) ? viewSeg : P.data.project.default_view;
  if (!viewSeg && !board) history.replaceState(null, '', `/p/${id}/${view}${location.search}`);
  current.key = withoutTask();
  P.view = view;
  const f = readFilters();
  const focusFilter = keepFocus && document.activeElement && document.activeElement.id === 'f-q';
  const caret = focusFilter ? document.activeElement.selectionStart : 0;
  const body = renderHeader(main, view, f, go);
  const draw = () => {
    if (document.documentElement.classList.contains('dragging') || document.querySelector('.lifted')) { setTimeout(() => P.rerender(), 400); return; }
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-drag]');
    const focusId = focused ? focused.dataset.drag : null;
    const sx = body.querySelector('[data-scroll]') ? body.querySelector('[data-scroll]').scrollLeft : 0;
    if (view === 'updates') { if (!body.dataset.drawn) { body.dataset.drawn = '1'; renderUpdates(body).catch((e) => toast(e.message, { error: true })); } return; }
    const fn = { board: renderBoard, list: renderList, calendar: renderCalendar, timeline: renderTimeline }[view];
    fn(body, readFilters(), ctx);
    const sc = body.querySelector('[data-scroll]');
    if (sc) sc.scrollLeft = sx;
    if (focusId) { const el = body.querySelector(`[data-drag="${CSS.escape(focusId)}"]`); if (el) (el.querySelector('[data-handle]') || el).focus({ preventScroll: true }); }
  };
  P.rerender = draw;
  draw();
  if (focusFilter) { const q = $('#f-q'); q.focus(); q.setSelectionRange(caret, caret); }
  startPolling();
}

function teardown() {
  stopPolling();
  destroyBoard(); destroyList(); destroyCalendar(); destroyWorkload();
  if (!location.pathname.startsWith('/p/') || !P.data || !location.pathname.startsWith(`/p/${P.data.project.id}`)) { destroyBulk(); P.selecting = false; }
  if (location.pathname !== '/board' && P.data && P.data.project.is_personal) P.data = null; // the board reloads fresh each visit
  P.rerender = () => {};
  // A fresh element each page, so listeners of the last page never pile up.
  const fresh = main.cloneNode(false);
  main.replaceWith(fresh);
  main = fresh;
}

async function openFromLink(id) {
  // /t/<id>: open the task over its project (or My Tasks for your own list).
  try {
    const d = await api(`tasks/${id}`);
    const dest = d.project.is_personal ? (d.project.id === state.me.board_id ? `/board?task=${id}` : `/my?task=${id}`) : `/p/${d.project.id}/${d.project.default_view}?task=${id}`;
    history.replaceState(null, '', dest);
  } catch {
    history.replaceState(null, '', '/my');
    toast('That task doesn’t exist, or you can’t open it.', { error: true });
  }
  return route();
}

function notFoundPage() {
  render(main, html`<div class="empty"><h1 id="page-title" tabindex="-1">Page not found</h1><p>The link may be old.</p><a class="btn primary" href="/my" data-link>Go to My Tasks</a></div>`);
}

// ---------------------------------------------------------------- changes from anywhere

onChange(async (what, data) => {
  if (what === 'quick-add') quickAdd({ projectId: P.data && (location.pathname.startsWith('/p/') || location.pathname === '/board') && P.canEdit ? P.data.project.id : null, title: (data && data.title) || '', go });
  else if (what === 'new-project') newProjectDialog(go);
  else if (what === 'new-workspace') newWorkspaceDialog(go);
  else if (what === 'workspace' || what === 'workspace-new') {
    if (what === 'workspace-new') { state.me = await api('me'); local.set(`ws.${state.me.email}`, state.wsId); }
    await loadWorkspace();
    drawShell();
  } else if (what === 'filters' || what === 'install') drawShell();
  else if (what === 'unread') { drawShell(); setBadge(state.unread); }
  else if (what === 'inbox-read') pollUnread();
  else if (what === 'tour') startTour();
  else if (what === 'task' || what === 'task-detail' || what === 'task-created') {
    if (!data) return;
    if (P.data && P.data.project.id === data.project_id && (location.pathname.startsWith('/p/') || location.pathname === '/board')) {
      const i = P.data.tasks.findIndex((x) => x.id === data.id);
      if (i >= 0) P.data.tasks[i] = { ...P.data.tasks[i], ...data }; else P.data.tasks.push(data);
      P.rerender();
    }
    if (location.pathname === '/my' && (syncTask(data) || what === 'task-created')) refreshMyTasks().catch(() => {});
    resetContentCalendar();
  } else if (what === 'task-trashed' || what === 'task-restored' || what === 'task-moved') {
    if (P.data && location.pathname === '/board') { await loadBoard(); P.rerender(); }
    else if (P.data && location.pathname.startsWith('/p/')) { await loadProject(P.data.project.id); P.rerender(); }
    if (location.pathname === '/my') route({ keepFocus: true });
  }
});

async function pollUnread() {
  try {
    const { unread } = await api('inbox/count');
    if (unread > state.unread && state.me.prefs.browser && document.hidden) {
      const { items } = await api('inbox?filter=unread');
      const { describe } = await import('./js/inbox.js');
      notifyNew(items.map((i) => ({ ...i, line: describe(i) })));
    }
    if (unread !== state.unread) { state.unread = unread; drawShell(); }
    setBadge(unread);
  } catch { /* next time */ }
}

boot();
