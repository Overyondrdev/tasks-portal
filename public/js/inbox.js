// The Inbox: the single place for alerts. One row per task (new events on it join that row), only what concerns
// you, newest first, unread on top. Open one to read it; Done takes it out of the Inbox.
import { api, avatar, changed, fmtAgo, html, icon, local, nameOf, raw, render, state, toast, today } from './core.js';
import { dueLabel } from './dates.js';
import { projectDot } from './taskui.js';


const SOCIAL = { assigned: 'assigned you', mentioned: 'mentioned you', comment: 'replied', completed: 'finished it', changes_requested: 'Library review asked for changes', unblocked: 'You can start: what it waited for is done', review_request: 'asks you to review it', ask_unanswered: 'hasn’t answered your ask yet',
  task_request: 'asks for your help', following: 'added you as a follower', at_risk: 'Won’t make its due date at the current workload', ask_answered: 'answered your request', joined: 'joined your workflow' };

/** One short line: the newest event first ("Mo mentioned you"), then how many updates, then due dates. */
export function describe(item, today = null) {
  if (item.kinds.includes('status_due')) return 'Time for this week’s status update';
  if (item.kinds.includes('request_delivered')) return 'Delivered in Marketing Requests, with tasks still open';
  if (item.last_kind === 'ask_overdue') return `Overdue: ${item.snippet || 'still waiting for you'}`;
  const parts = [];
  const k = item.last_kind;
  if (k && k in SOCIAL) {
    const who = item.last_actor ? (item.last_actor.name || nameOf(item.last_actor.email)).split(' ')[0] : 'Someone';
    parts.push(k === 'unblocked' || k === 'changes_requested' ? SOCIAL[k] : `${who} ${SOCIAL[k]}`);
    const others = item.kinds.filter((x) => x !== k && x in SOCIAL);
    if (others.includes('assigned') && k !== 'assigned') parts.push('assigned to you');
    if (others.includes('mentioned') && k !== 'mentioned') parts.push('you were mentioned');
  }
  if (item.kinds.includes('overdue') && !item.task_done) parts.push(`Overdue${item.task_due && today ? `: was due ${dueLabel(item.task_due, today)}` : ''}`);
  else if (item.kinds.includes('due_soon') && !item.task_done) parts.push(item.task_due && today ? `Due ${dueLabel(item.task_due, today).toLowerCase()}` : 'Due soon');
  return parts.join(' · ') || 'Updated';
}
const systemOnly = (it) => it.kinds.every((k) => k === 'due_soon' || k === 'overdue');

export async function renderInbox(main, { openTask }) {
  const filter = new URLSearchParams(location.search).get('show') === 'unread' ? 'unread' : 'all';
  render(main, html`<header class="page-head"><p class="eyebrow">Inbox</p><h1 id="page-title" tabindex="-1">Inbox</h1>
    <p class="lede">Only what needs you.</p></header>
    <div class="skel">${[1, 2, 3].map(() => html`<div class="skel-row tall"></div>`)}</div>`);
  const data = await api(`inbox?filter=${filter}`);
  state.unread = data.unread;
  changed('unread');
  for (const it of data.items) for (const a of it.actors) if (a.name) state.names.set(a.email, a.name);
  render(main, html`<header class="page-head"><p class="eyebrow">Inbox</p><h1 id="page-title" tabindex="-1">Inbox</h1>
    <p class="lede">Only what needs you.</p></header>
  <div class="inbox-bar">
    <nav class="seg" aria-label="Show"><a href="/inbox" data-link class="seg-btn" ${filter === 'all' ? raw('aria-current="true"') : ''}>All</a><a href="/inbox?show=unread" data-link class="seg-btn" ${filter === 'unread' ? raw('aria-current="true"') : ''}>Unread${data.unread ? ` (${data.unread})` : ''}</a></nav>
    <span class="spacer"></span>
    ${data.unread ? html`<button type="button" class="btn sm" data-all-read>Mark all read</button>` : ''}
    ${data.items.some((i) => i.read) ? html`<button type="button" class="btn sm" data-clear-read>Clear read</button>` : ''}
  </div>
  ${data.items.length ? html`<ul class="inbox-list">${data.items.map((it) => html`<li class="ib-item${it.read ? '' : ' unread'}${it.action_needed && !it.read ? ' action' : ''}" data-item="${it.id}">
      <span class="ib-who">${it.last_actor ? avatar(it.last_actor.email) : it.actors.length ? avatar(it.actors[it.actors.length - 1].email) : html`<span class="y-av y-av--md av-sys" aria-hidden="true">${icon(it.kinds.includes('overdue') ? 'alert' : 'calendar', 16)}</span>`}</span>
      ${it.task_id ? html`<button type="button" class="ib-main" data-open="${it.task_id}" data-id="${it.id}">` : html`<a class="ib-main" href="/p/${it.project_id}/updates" data-link data-proj-item="${it.id}">`}
        <span class="ib-line">${it.read ? '' : html`<span class="dot" aria-hidden="true"></span><span class="sr">Unread: </span>`}<b>${describe(it, today())}</b>${it.events > 1 ? html` <span class="count-pill">${it.events} updates</span>` : ''}</span>
        <span class="ib-task${it.task_done ? ' done' : ''}">${it.task_title || it.project_name || 'A project'}</span>
        ${it.snippet && it.snippet !== it.task_title && !systemOnly(it) ? html`<span class="ib-snippet">${it.snippet}</span>` : ''}
        <span class="ib-foot">${it.project_name ? html`${projectDot(it.project_color)}<span>${it.project_name}</span> · ` : ''}<time datetime="${it.updated_at}">${fmtAgo(it.updated_at)}</time></span>
      ${it.task_id ? raw('</button>') : raw('</a>')}
      <span class="ib-actions">
        ${it.read ? html`<button type="button" class="icon-btn sm" data-unread="${it.id}" aria-label="Mark unread" title="Mark unread">${icon('dot', 16)}</button>` : html`<button type="button" class="icon-btn sm" data-read="${it.id}" aria-label="Mark read" title="Mark read">${icon('check', 16)}</button>`}
        <button type="button" class="icon-btn sm" data-archive="${it.id}" aria-label="Done: take it out of the Inbox" title="Done">${icon('archive', 16)}</button>
      </span></li>`)}</ul>`
    : html`<div class="empty teach"><h2>${filter === 'unread' ? 'Nothing unread' : 'All clear'}</h2><p>When someone assigns you a task, @mentions you or replies on a task you follow, it shows up here. Due dates too.
      You get an email only when something needs you and you haven’t seen it here; change that in <a href="/profile#email" data-link>Email settings</a> on your profile.</p></div>`}`);

  if (main.dataset.wired) return;
  main.dataset.wired = '1';
  const reload = () => renderInbox(main, { openTask });
  main.addEventListener('click', async (e) => {
    const b = (s) => e.target.closest(s);
    try {
      if (b('[data-all-read]')) { const r = await api('inbox/read', { method: 'POST', body: { all: true } }); state.unread = r.unread; changed('unread'); return reload(); }
      if (b('[data-clear-read]')) { await api('inbox/archive', { method: 'POST', body: { all_read: true } }); toast('Cleared.'); return reload(); }
      const rd = b('[data-read]');
      if (rd) { const r = await api('inbox/read', { method: 'POST', body: { ids: [rd.dataset.read] } }); state.unread = r.unread; changed('unread'); return reload(); }
      const ur = b('[data-unread]');
      if (ur) { const r = await api(`inbox/${ur.dataset.unread}/unread`, { method: 'POST' }); state.unread = r.unread; changed('unread'); return reload(); }
      const ar = b('[data-archive]');
      if (ar) {
        const li = ar.closest('[data-item]');
        li.classList.add('leaving');
        const r = await api('inbox/archive', { method: 'POST', body: { id: ar.dataset.archive } });
        state.unread = r.unread; changed('unread');
        const next = li.nextElementSibling || li.previousElementSibling;
        li.remove();
        if (next) (next.querySelector('.ib-main') || next).focus(); else reload();
        return;
      }
      const pi = b('[data-proj-item]');
      if (pi) { api('inbox/read', { method: 'POST', body: { ids: [pi.dataset.projItem] } }).then((r) => { state.unread = r.unread; changed('unread'); }).catch(() => {}); return; }
      const o = b('[data-open]');
      if (o) {
        const li = o.closest('[data-item]');
        if (li.classList.contains('unread')) { li.classList.remove('unread', 'action'); const dot = li.querySelector('.dot'); if (dot) dot.remove(); }
        openTask(o.dataset.open);
      }
    } catch (err) { toast(err.message, { error: true }); }
  });
  local.set('inbox.seen', new Date().toISOString());
}
