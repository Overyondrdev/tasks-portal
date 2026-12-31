// Yondr Tasks: the app shell. Sign-in is checked by the Worker on every request; this page only ever shows what the
// API gives the signed-in person. One page: the sidebar, a router, keyboard shortcuts, the task panel and polling.
//   /my  /board  /inbox  /p/:id/(board|list|calendar|timeline)  /t/:id  /w/:id(/members|/trash)  /tasks?…  /filters/:id
//   /search?q=  /profile (was /settings, which still opens it)  /help  /workload  /calendar  /portfolio  /p/:id/updates
//   ?task=<id> on any of them opens that task in the panel.
import { $, api, avatar, changed, html, icon, local, modKey, nameOf, onChange, raw, render, state, toast, typing } from './js/core.js';
import { openTask, closeTask, isOpen, openId } from './js/detail.js';
import { refreshMyTasks, renderMyTasks, syncTask } from './js/mytasks.js';
import { renderInbox } from './js/inbox.js';
import { renderHandoffs } from './js/handoffs.js';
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
import { canInstall, isInstalled, install, notifyNew, setBadge, setupPwa } from './js/pwa.js';

let main = $('#main');
let current = { key: null };
let myPrefetch = null;

// ---------------------------------------------------------------- boot

async function boot() {
  setupPwa();
  if (/^\/(my)?$/.test(location.pathname) && local.get('tasks.myView', 'board') === 'list') myPrefetch = api('my-tasks').catch(() => null);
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
  // Google photos and directory names for every avatar (yondr-avatar.js); without them everyone keeps their initials.
  if (globalThis.YondrAvatar) YondrAvatar.load().catch(() => {});
  await route();
  setBadge(state.unread);
  setInterval(pollUnread, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollUnread(); });
  makeTour();
  if (tour && state.me.workspaces.length) tour.auto();
}

// ---------------------------------------------------------------- the tour (the UI kit's yondr-tour.js; handbook 13 "Tours")
// Once on a person's first visit, tracked by login (/api/tour); Tour in the sidebar, Settings and Help replay it. Step 4
// opens My tasks; the tour comes back to where it started. A new feature: a step with since: TOUR_VERSION + 1, then
// bump TOUR_VERSION (people who saw the tour get a mini tour of the new steps, once); major: false keeps it out of the
// full tour (its text then goes in Help).
const TOUR_VERSION = 1;
const toMyTasks = async () => {
  if (location.pathname !== '/my' && location.pathname !== '/board') { history.pushState(null, '', '/my'); await route(); }
  for (let i = 0; i < 40 && !$('main [data-open]'); i++) await new Promise((r) => setTimeout(r, 50));
  return true;
};
const TOUR_STEPS = [
  { id: 'my', target: '[data-nav="my"]', title: 'Your day starts here', body: 'My tasks opens your board: your own to-dos and everything assigned to you, in every project.', since: 1 },
  { id: 'board', target: '[data-nav="board"]', title: 'Your own board', body: 'To do, Doing and Done. Each project task links to its project. Only you see it.', since: 1 },
  { id: 'projects', target: '.y-sb-nav [data-y-id^="p-"], [data-nav-projects]', title: 'Drag to move work', body: 'Open a project as a board and drag cards between columns. On a phone, press and hold.', since: 1 },
  { id: 'panel', target: 'main [data-open]', before: toMyTasks, title: 'Everything about a task', body: 'Click a task to open it: dates, files, comments and subtasks.', since: 1 },
  { id: 'inbox', target: '[data-nav="inbox"]', title: 'Only what needs you', body: 'The Inbox collects mentions, replies and due dates. Workload shows who has room.', since: 1 },
];
let tour = null, tourFrom = null;
function makeTour() {
  if (tour || !globalThis.YondrTour) return;
  tour = YondrTour.create({
    id: 'tasks', version: TOUR_VERSION, steps: TOUR_STEPS, user: state.me.email, roles: [state.me.app_role || 'member'],
    api: '/api/tour', headers: { 'x-yondr-tasks': '1' },
    onOpen: () => { tourFrom = location.pathname + location.search; },
    onClose: () => { if (tourFrom && location.pathname + location.search !== tourFrom) go(tourFrom); tourFrom = null; },
  });
}
function startTour() { makeTour(); if (shell) shell.closeDrawer(); if (tour) tour.start(); }

async function loadWorkspace() {
  if (!state.wsId) { state.ws = null; return; }
  try { state.ws = await api(`workspaces/${state.wsId}`); for (const m of state.ws.members) if (m.name) state.names.set(m.email, m.name); } catch { state.ws = null; }
}

// ---------------------------------------------------------------- the shell (sidebar)
// The UI kit's collapsible sidebar (handbook 13 "UI kit"; public/yondr-shell.js, an unchanged copy): this app renders
// the markup itself with the escaping html`` template (same classes as the kit's contract), and YondrShell.wire() adds
// the 64 px rail, the peek, the pin, the phone drawer, the "[" shortcut and the remembered pin.

let shell = null;
const kit = (name, cls) => raw(globalThis.YondrShell ? YondrShell.icon(name, cls) : '');
const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };

function drawShell() {
  const me = state.me;
  const projects = state.ws ? state.ws.projects.filter((p) => !p.archived_at) : [];
  const path = location.pathname;
  const on = (href) => path === href || path.startsWith(`${href}/`);
  const cur = (href) => (on(href) ? 'aria-current="page"' : '');
  const pinned = !!(shell && shell.isPinned());
  const team = me.workspaces.length > 0;
  const unread = state.unread > 99 ? '99+' : String(state.unread || '');
  // One sidebar item: a link (data-link: the app's router), an icon or a project square, a label, a count.
  const item = ({ href, id, label, ic, sq, count, countLabel, extra = '', attrs = '', quiet = false }) => html`<a class="y-sb-i${quiet ? ' y-sb-quiet' : ''}" href="${href}" data-link data-y-id="${id}" data-y-tip="${label}${count ? ` · ${countLabel}` : ''}" ${raw(attrs)} ${raw(cur(href))}>${sq || kit(ic)}<span class="y-sb-lb">${label}</span>${extra}${count ? html`<span class="y-sb-cnt" aria-hidden="true">${count}</span><span class="y-vh">, ${countLabel}</span>` : ''}</a>`;
  const ws = state.ws && me.workspaces.find((w) => w.id === state.wsId);
  const role = ws && ROLE_LABEL[ws.role] ? ROLE_LABEL[ws.role] : me.app_role === 'owner' ? 'Owner' : '';
  render($('#side'), html`
    <div class="y-sb-top"><a class="y-sb-logo" href="https://overyondrdev.com/" aria-label="Yondr Dev Portal — all portals"><img class="y-light-only" src="/brand/yondr-dark-green.svg" alt="" width="78" height="19" /><img class="y-dark-only" src="/brand/yondr-off-white.svg" alt="" width="78" height="19" /></a>
      ${toolLink()}
      <button type="button" class="y-sb-close" aria-label="Close menu">${kit('x', 'y-i--sm')}</button></div>
    <div class="y-sb-row"><button type="button" class="y-sb-search" data-search data-y-id="search" data-y-tip="Search (${modKey} K)">${kit('search', 'y-i--sm')}<span class="y-sb-lb">Search</span><span class="y-kbd" aria-hidden="true">${modKey} K</span></button>
      <button type="button" class="y-sb-pin" aria-controls="side" aria-pressed="${pinned ? 'true' : 'false'}" aria-label="${pinned ? 'Unpin the sidebar' : 'Keep the sidebar open'}" title="${pinned ? 'Unpin the sidebar' : 'Keep the sidebar open'} ( [ )">${kit('pin', 'y-i--sm')}</button></div>
    <button type="button" class="y-sb-action" data-quick-add data-y-id="action" data-y-tip="New task (Q)">${kit('plus', 'y-i--sm')}<span class="y-sb-lb">New task</span></button>
    <nav class="y-sb-nav" aria-label="Tasks sections">
      ${item({ href: '/my', id: 'my', label: 'My tasks', ic: 'checkc', attrs: 'data-nav="my"' })}
      ${item({ href: '/board', id: 'board', label: 'My board', ic: 'board', attrs: 'data-nav="board"', extra: html`<span class="y-vh"> (only you)</span>` })}
      ${item({ href: '/inbox', id: 'inbox', label: 'Inbox', ic: 'inbox', count: unread, countLabel: `${unread} unread`, attrs: 'data-nav="inbox"' })}
      ${item({ href: '/handoffs', id: 'handoffs', label: 'Hand-offs', ic: 'route', attrs: 'data-nav="handoffs"' })}
      ${team ? html`
      ${item({ href: '/workload', id: 'workload', label: 'Workload', ic: 'users', attrs: 'data-nav="workload" data-nav-team' })}
      ${item({ href: '/calendar', id: 'calendar', label: 'Calendar', ic: 'cal', attrs: 'data-nav="calendar"' })}
      ${item({ href: '/portfolio', id: 'portfolio', label: 'Portfolio', ic: 'grid', attrs: 'data-nav="portfolio"' })}
      <p class="y-sb-h" data-nav-projects>Projects</p>
      ${me.workspaces.length > 1 ? html`<label class="y-vh" for="ws-pick">Workspace</label><select id="ws-pick" class="ws-pick" data-ws>${me.workspaces.map((w) => html`<option value="${w.id}" ${w.id === state.wsId ? raw('selected') : ''}>${w.name}</option>`)}</select>` : ''}
      ${projects.filter((p) => !p.is_personal).map((p) => item({ href: `/p/${p.id}`, id: `p-${p.id}`, label: p.name, sq: html`<span class="y-sb-sq pc-${p.color || 'forest'}"></span>`, extra: p.privacy === 'private' ? html`${kit('lock', 'y-i--sm sb-lock')}<span class="y-vh"> (private)</span>` : '' }))}
      ${state.ws && state.ws.can_create ? html`<button type="button" class="y-sb-i y-sb-quiet" data-new-project data-y-id="new-project" data-y-tip="New project">${kit('plus')}<span class="y-sb-lb">New project</span></button>` : ''}
      ${state.wsId ? item({ href: `/w/${state.wsId}`, id: 'ws', label: state.ws ? state.ws.workspace.name : 'Workspace', ic: 'home', attrs: 'data-nav="workspace"', quiet: true }) : ''}
      ${state.filters.length ? html`<p class="y-sb-h">Saved filters</p>${state.filters.map((f) => item({ href: `/filters/${f.id}`, id: `f-${f.id}`, label: f.name, ic: 'filter' }))}` : ''}`
      : html`<p class="y-sb-h" data-nav-projects>Projects</p><button type="button" class="y-sb-i y-sb-quiet" data-new-ws data-y-id="new-ws" data-y-tip="Create a workspace">${kit('plus')}<span class="y-sb-lb">Create a workspace</span></button>`}
    </nav>
    <div class="y-sb-foot">
      ${canInstall() && !isInstalled() && !local.get('pwa.tip.dismissed', false) ? html`<div class="side-tip"><p>Use Tasks as a desktop app.</p><button type="button" class="y-btn y-btn--sm y-btn--primary" data-install>Install</button><button type="button" class="y-btn y-btn--sm y-btn--quiet" data-install-later>Not now</button></div>` : ''}
      <button type="button" class="y-sb-i" data-tour data-y-id="tour" data-y-tip="Tour">${kit('help')}<span class="y-sb-lb">Tour</span></button>
      ${item({ href: '/help', id: 'help', label: 'Help', ic: 'book' })}
      <a class="y-sb-me" href="/profile" data-link data-y-tip="${me.name || me.email} · Your profile" ${raw(cur('/profile'))}>${avatar(me.email, { size: 'lg' })}<span class="y-sb-lb"><span>${me.name || nameOf(me.email)}</span><small>${role ? `${role} · Your profile` : 'Your profile'}</small></span></a>
    </div>`);
  const mtop = $('#mtop-unread');
  if (mtop) { mtop.textContent = state.unread ? unread : ''; mtop.hidden = !state.unread; }
  const menu = $('[data-menu-btn]');
  if (menu) menu.setAttribute('aria-label', state.unread ? `Menu, ${unread} unread in the Inbox` : 'Menu');
  fitNav();
}
/** The 64 px rail keeps its tooltips outside the sidebar; with more projects than fit, the kit's .y-sb-scroll lets its
 *  list scroll instead (the tooltips give way to the items' native title there). */
function fitNav() {
  const side = $('#side');
  const nav = side && side.querySelector('.y-sb-nav');
  if (!nav) return;
  side.classList.remove('y-sb-scroll');
  const tall = nav.scrollHeight > nav.clientHeight + 1;
  side.classList.toggle('y-sb-scroll', tall);
  const rail = document.documentElement.classList.contains('y-rail');
  for (const el of nav.querySelectorAll('[data-y-tip]')) {
    if (tall && rail) el.title = el.getAttribute('data-y-tip') || '';
    else el.removeAttribute('title');
  }
}
/** "Tasks" in the sidebar header and the phone menu bar, with the Tasks tile from the portal icon map (yondr-icons.js). */
function toolLink() {
  const I = globalThis.YondrIcons;
  const tile = I ? I.tile('tasks', { size: 'xs' }) : '';
  return tile ? html`<a class="y-sb-tool y-sb-tool--ic" href="/my" data-link>${raw(tile)}<span>Tasks</span></a>` : html`<a class="y-sb-tool" href="/my" data-link>Tasks</a>`;
}

function wireShell() {
  const mtool = $('.y-mbar .y-sb-tool');
  if (mtool && globalThis.YondrIcons) mtool.replaceWith(render(document.createElement('div'), toolLink()).firstElementChild);
  // The rail, the phone drawer and "[" (the kit). Choosing anything in the drawer closes it.
  if (globalThis.YondrShell) shell = YondrShell.wire({ sidebar: $('#side'), user: state.me.email, onSelect: () => {}, onToggle: () => requestAnimationFrame(fitNav) });
  window.addEventListener('resize', fitNav);
  fitNav();
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    // My work's List / Board switch: remembered, so My tasks opens the view the person chose (the board by default).
    if (a && a.dataset.myview) local.set('tasks.myView', a.dataset.myview);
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
    else if (e.target.closest('[data-tour]')) { closeSide(); startTour(); }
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
/** Close the phone drawer if it is open (the kit returns focus to the Menu button). */
function closeSide() { if (shell && document.documentElement.classList.contains('y-drawer-open')) shell.closeDrawer(); }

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
function showTask(id, { dialog = false } = {}) {
  const u = new URL(location.href);
  if (u.searchParams.get('task') !== id) { u.searchParams.set('task', id); history.pushState(null, '', u.pathname + u.search); }
  openTask(id, { dialog, onClose: () => { if (taskParam()) history.pushState(null, '', withoutTask()); } });
}
const asDialog = () => location.pathname === '/board' || location.pathname === '/my';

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
    if (task && task !== openId()) openTask(task, { dialog: asDialog(), onClose: () => { if (taskParam()) history.pushState(null, '', withoutTask()); } });
    if (!task && isOpen()) closeTask({ silent: true });
    return;
  }
  if (path === '/' || path === '/index.html') { history.replaceState(null, '', '/my'); return route(); }
  // My tasks opens as a board, like Asana's (owner, 21 Dec 2026), unless the person switched to the list.
  if (path === '/my' && local.get('tasks.myView', 'board') !== 'list') { history.replaceState(null, '', `/board${location.search}`); return route(); }
  // Settings became Your profile (your picture at the foot of the sidebar): old links and emails still get there.
  if (path === '/settings') { history.replaceState(null, '', `/profile${location.search}${location.hash}`); return route(); }
  const t = path.match(/^\/t\/([\w-]+)$/);
  if (t) return openFromLink(t[1]);
  if (isOpen() && (!task || task !== openId())) closeTask({ silent: true });
  current = { key };
  teardown();
  document.body.removeAttribute('data-sidebar'); // boards and timelines set it again (routeProject)
  drawShell();
  // On My work (the board and the list) a task opens in a dialog, not the side panel (owner, 21 Dec 2026).
  const ctx = { openTask: (path === '/board' || path === '/my') ? (id) => showTask(id, { dialog: true }) : showTask, go };
  try {
    if (path === '/my') await renderMyTasks(main, { ...ctx, prefetched: myPrefetch && (await myPrefetch) });
    else if (path === '/board') await routeProject(path, ctx, keepFocus, { board: true });
    else if (path === '/inbox') await renderInbox(main, ctx);
    else if (path === '/handoffs') await renderHandoffs(main, ctx);
    else if (path === '/profile') renderSettings(main);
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
  if (task && task !== openId()) openTask(task, { dialog: asDialog(), onClose: () => { if (taskParam()) history.pushState(null, '', withoutTask()); } });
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
  // Boards and timelines are wide canvases: the sidebar stays the rail there, even when pinned (UI kit, handbook 13).
  // My board is where My tasks opens (owner, 21 Dec 2026), so it keeps the person's sidebar choice like My tasks did.
  if (!board && (view === 'board' || view === 'timeline')) document.body.setAttribute('data-sidebar', 'rail'); else document.body.removeAttribute('data-sidebar');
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
  delete fresh.dataset.wired; // the copy must not inherit "already wired": the next page wires its own clicks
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
  if (what === 'quick-add') quickAdd({ projectId: P.data && (location.pathname.startsWith('/p/') || location.pathname === '/board') && P.canEdit ? P.data.project.id : null, sectionId: (data && data.sectionId) || null, title: (data && data.title) || '', go });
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
    // My board also holds my project tasks: a change to one (or a new one assigned to me) reloads the board.
    if (P.data && location.pathname === '/board' && data.project_id !== P.data.project.id
      && ((P.task(data.id) && P.task(data.id).from_project) || (what === 'task-created' && data.assignee === state.me.email))) { await loadBoard(); P.rerender(); }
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
