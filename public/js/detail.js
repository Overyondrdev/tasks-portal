// The task panel: everything about one task, edited in place. Opens beside the board/list (full screen on phones),
// keeps the page behind it, and closes with Escape (focus goes back where it was). Changes are optimistic.
// While open it checks for other people's changes every 20 seconds ("Updated by Mae just now").
import {
  $, $$, api, askText, avatar, changed, confirmDialog, dialog, html, icon, learnNames, nameOf, onChange, PRIORITIES, PRIORITY_LABEL, raw, render, state,
  STATUS_LABEL, STATUSES, toast, fmtAgo, today,
} from './core.js';
import { addDays } from './dates.js';
import { renderRich } from './text.js';
import { FREQS, describeRule } from './recur.js';
import { dueChip, completeBtn } from './taskui.js';
import { P, popMenu } from './project.js';
import { CHANNEL_LABEL, CHANNELS, EFFORT_SIZES, effortLabel, fieldText } from './fields.js';
import { ruleName } from './rules.js';

const LINK_LABEL = { request: 'Marketing request', asset: 'Asset', asset_review: 'Asset review', feedback: 'Feedback' };
import { assetsSlot, mountTaskAssets, reviewActivity } from './integrations.js';
import { askForHelpDialog, canGive, fitDialog, handoffBlock, myLines, runAsk } from './handoffs.js';

let pane = null;
let scrim = null; // the backdrop when a task opens as a dialog (My work)
let d = null;             // GET /api/tasks/:id
let opener = null;
let poll = null;
let people = [];          // who can be @mentioned (the project's people)
let ctxProject = { id: null, people: [], sections: [], tasks: [] };
let onCloseCb = null;
const mentions = new Map(); // "@Name" → email, for the comment being written

let lines = { under: [], above: [] }; // who I can give work to (src/lines.js via GET /api/lines/me)
myLines().then((l) => { lines = l; if (d) draw(); });
const fmtDay = (x) => (x ? new Date(`${x}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
const ACTIVITY = {
  asked: (a) => `asked ${nameOf(a.detail.to)} for help${a.detail.due ? ` (by ${fmtDay(a.detail.due)})` : ''}`,
  date_asked: (a) => `asked ${nameOf(a.detail.to)} to move the due date to ${fmtDay(a.detail.due)}`,
  ask_accepted: (a) => `took it on${a.detail.due ? `, due ${fmtDay(a.detail.due)}` : ''}${a.detail.on_behalf_of ? ` for ${nameOf(a.detail.on_behalf_of)}` : ''}`,
  date_accepted: (a) => `agreed the due date ${fmtDay(a.detail.due)}`,
  date_suggested: (a) => `suggested ${fmtDay(a.detail.due)} instead`,
  ask_declined: (a) => `said no${a.detail.on_behalf_of ? ` for ${nameOf(a.detail.on_behalf_of)}` : ''}: ${a.detail.reason || ''}`,
  ask_passed: (a) => `passed the baton to ${nameOf(a.detail.to)}`,
  ask_withdrawn: () => 'withdrew the request',
  created: (a) => (a.detail.recurring_from ? 'created the next one in the series' : 'created this task'),
  assigned: (a) => (a.detail.to ? `assigned it to ${nameOf(a.detail.to)}` : 'removed the assignee'),
  completed: () => 'marked it done',
  reopened: () => 'marked it not done',
  moved: () => 'moved it to another section',
  trashed: () => 'moved it to the trash',
  restored: () => 'restored it',
  review_result: reviewActivity, // the Asset Library review moved it (js/integrations.js)
  request_state: (a) => ({ delivered: `delivered ${a.detail.ref || 'the request'} in Marketing Requests`, cancelled: `cancelled ${a.detail.ref || 'the request'} in Marketing Requests, so the project was archived` }[a.detail.state] || `reopened ${a.detail.ref || 'the request'} in Marketing Requests`),
  attached: (a) => `attached ${a.detail.name}`,
  removed_file: (a) => `removed ${a.detail.name}`,
  blocked_by: () => 'added a task it waits for',
  unblocked_by: () => 'removed a task it waited for',
  collaborators: (a) => [a.detail.added && a.detail.added.length ? `added ${a.detail.added.map(nameOf).join(', ')}` : '', a.detail.removed && a.detail.removed.length ? `removed ${a.detail.removed.map(nameOf).join(', ')}` : ''].filter(Boolean).join(' and ') + ' as collaborators',
  auto: (a) => {
    const inner = ACTIVITY[a.detail.as] && a.detail.as !== 'auto' ? ACTIVITY[a.detail.as](a) : 'made a change';
    return `${inner} (done automatically by the rule “${ruleName(a.detail.rule)}”)`;
  },
  linked: (a) => `linked ${LINK_LABEL[a.detail.type] ? `the ${LINK_LABEL[a.detail.type].toLowerCase()}` : 'an item'} “${a.detail.title}”`,
  unlinked: (a) => `removed the link to “${a.detail.title}”`,
  link_status: (a) => `“${a.detail.title}” is now ${a.detail.status || 'without a status'}`,
  moved_project: (a) => `moved it from ${a.detail.from_name || 'another project'} to ${a.detail.to_name || 'this project'}`,
  changed: (a) => {
    const c = a.detail;
    const v = (x) => (x == null || x === '' ? 'nothing' : x);
    if (c.field === 'title') return `renamed it “${c.to}”`;
    if (c.field === 'due_date') return c.to ? `set the due date to ${c.to}` : 'removed the due date';
    if (c.field === 'start_date') return c.to ? `set the start date to ${c.to}` : 'removed the start date';
    if (c.field === 'priority') return `set the priority to ${PRIORITY_LABEL[c.to] || v(c.to)}`;
    if (c.field === 'status') return `set the status to ${STATUS_LABEL[c.to] || v(c.to)}`;
    if (c.field === 'description') return 'edited the description';
    if (c.field === 'tags') return [c.added.length ? `added ${c.added.map((t) => `#${t}`).join(' ')}` : '', c.removed.length ? `removed ${c.removed.map((t) => `#${t}`).join(' ')}` : ''].filter(Boolean).join(' and ');
    if (c.field === 'recurrence') return c.to ? `set it to repeat: ${describeRule(c.to).toLowerCase()}` : 'stopped it repeating';
    if (c.field === 'effort') return c.to == null ? 'removed the effort' : `set the effort to ${effortLabel(c.to)}`;
    if (c.field === 'publish_date') return c.to ? `set the go-live date to ${c.to}` : 'removed the go-live date';
    if (c.field === 'channel') return c.to ? `set the channel to ${CHANNEL_LABEL[c.to] || c.to}` : 'removed the channel';
    if (c.field === 'custom') return c.to == null ? `cleared ${c.name}` : `set ${c.name} to ${c.type === 'person' ? nameOf(c.to) : [].concat(c.to).join(', ')}`;
    return 'changed it';
  },
};

export const isOpen = () => !!pane;
export const openId = () => (d && d.task ? d.task.id : null);

/** Open a task. `onClose` runs when the panel closes (the page updates its URL). */
export async function openTask(id, { from = document.activeElement, onClose, dialog = false } = {}) {
  opener = from && from !== document.body ? from : opener;
  onCloseCb = onClose || onCloseCb;
  if (!pane) {
    pane = document.createElement('aside');
    pane.className = dialog ? 'pane as-dialog' : 'pane';
    // My work opens a task as a dialog over the board (owner, 21 Dec 2026): centred, with a scrim; the scrim closes it.
    if (dialog) {
      pane.setAttribute('role', 'dialog');
      pane.setAttribute('aria-modal', 'true');
      scrim = document.createElement('div');
      scrim.className = 'pane-scrim';
      scrim.addEventListener('click', () => closeTask());
      document.body.append(scrim);
      requestAnimationFrame(() => scrim && scrim.classList.add('in'));
    }
    pane.id = 'task-pane';
    pane.setAttribute('aria-labelledby', 'pane-title');
    pane.tabIndex = -1;
    render(pane, html`<div class="pane-load"><div class="spinner" role="status" aria-label="Loading the task"></div></div>`);
    document.body.append(pane);
    document.documentElement.classList.add(dialog ? 'pane-dialog' : 'pane-open');
    requestAnimationFrame(() => pane && pane.classList.add('in'));
    pane.addEventListener('keydown', onKey);
    pane.addEventListener('click', onClick);
    pane.addEventListener('change', onChangeEvt);
    pane.addEventListener('input', onInput);
    pane.addEventListener('submit', onSubmit);
    pane.addEventListener('people:select', onPeople);
    pane.addEventListener('dragover', (e) => { if (canEdit() && e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); pane.classList.add('drop'); } });
    pane.addEventListener('dragleave', (e) => { if (e.target === pane) pane.classList.remove('drop'); });
    pane.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); pane.classList.remove('drop'); upload([...e.dataTransfer.files]); } });
  }
  try {
    d = await api(`tasks/${id}`);
  } catch (e) {
    toast(e.message, { error: true });
    closeTask();
    return;
  }
  learnNames(d.names);
  for (const f of d.followers) if (f.name) state.names.set(f.email, f.name);
  await loadContext();
  if (!d) return;
  draw({ focusTitle: true });
  startPoll();
  changed('inbox-read');
}

export function closeTask({ silent = false } = {}) {
  if (!pane) return;
  stopPoll();
  const p = pane;
  pane = null;
  d = null;
  if (scrim) { const sc = scrim; scrim = null; sc.classList.remove('in'); setTimeout(() => sc.remove(), 180); }
  document.documentElement.classList.remove('pane-open', 'pane-dialog');
  p.classList.remove('in');
  setTimeout(() => p.remove(), 180);
  if (opener && document.contains(opener)) opener.focus();
  else { const t = document.querySelector('#page-title'); if (t) t.focus(); }
  opener = null;
  const cb = onCloseCb;
  onCloseCb = null;
  if (cb && !silent) cb();
}

const canEdit = () => d && ['edit', 'manage'].includes(d.project.level) && !d.task.trashed_at;
/** Who says how big it is: the person doing it, or someone above them (src/asks.js maySize). */
const maySizeIt = (t) => mineOnly() || (t.assignee && (t.assignee === state.me.email || lines.under.includes(t.assignee)));
/** Someone else's work outside my line: its dates come from their workload (src/fit.js), so I can't change them. */
const datesLocked = (t) => !mineOnly() && t.assignee && t.assignee !== state.me.email && !lines.under.includes(t.assignee);
/**
 * A task's people by role (owner, 2 Jan 2027): the requester and the approvers (who asked for it and approved it), the
 * contributors (the assignee and the people helping do it) and the followers (watching: they see it and its updates and
 * change nothing). Anyone on the task can add followers from anywhere at Yondr; adding a contributor outside your reporting
 * line sends them a request to help.
 */
function peopleBlock(edit) {
  const pp = d.people || { requester: null, approvers: [], contributors: [], followers: [] };
  const who = (p, extra = '') => html`<span class="follower">${avatar(p.email, { size: 'sm' })}<span>${nameOf(p.email)}</span>${extra}</span>`;
  const rm = (p) => (edit && p.email !== state.me.email) || p.email === state.me.email ? html`<button type="button" class="icon-btn xs" data-unfollow="${p.email}" aria-label="Remove ${nameOf(p.email)}">${icon('x', 12)}</button>` : '';
  const row = (label, body, hint = '') => html`<div class="prow"><dt>${label}</dt><dd>${body}${hint ? html`<p class="hint">${hint}</p>` : ''}</dd></div>`;
  const helping = (d.asks || []).filter((a) => a.kind === 'help');
  return html`<section class="pane-sec people" aria-labelledby="h-people"><div class="sec-head"><h3 id="h-people">People</h3></div>
    <dl class="people-rows">
      ${pp.requester ? row('Requester', who(pp.requester)) : ''}
      ${pp.approvers.length ? row(pp.approvers.length > 1 ? 'Approvers' : 'Approver', html`<div class="followers">${pp.approvers.map((p) => who(p))}</div>`) : ''}
      ${row('Contributors', html`<div class="followers">${pp.contributors.length ? pp.contributors.map((p) => who(p, p.assignee ? html`<span class="tag sm">Assignee</span>` : rm(p))) : html`<span class="hint">Nobody yet</span>`}
        ${helping.map((a) => html`<span class="follower pending">${avatar(a.to, { size: 'sm' })}<span>${nameOf(a.to)}</span><span class="tag sm">Asked to help</span></span>`)}
        ${edit ? html`<label class="sr" for="d-contrib">Add a contributor</label><input id="d-contrib" class="input bare" type="email" data-people data-pick="contributor" placeholder="Add someone doing the work" autocomplete="off" />` : ''}</div>`,
        edit ? 'The people doing the work. Someone outside your reporting line gets a request to help.' : '')}
      ${row('Followers', html`<div class="followers">${pp.followers.map((p) => who(p, rm(p)))}
        <label class="sr" for="d-follow">Add a follower</label><input id="d-follow" class="input bare" type="email" data-people data-pick="follower" placeholder="Add anyone at Yondr" autocomplete="off" /></div>`,
        'Followers see the task and its updates. They don’t change the work.')}
    </dl></section>`;
}

/** A task on My board (or an older personal list): always yours, so no assignee, comments, followers or dependencies. */
const mineOnly = () => d && d.project.is_personal;
const BOARD_HIDES = ['effort', 'live', 'channel', 'deps', 'follow'];

// ---------------------------------------------------------------- drawing

// Optional properties: shown when they have a value, or once someone picks them from "+ Add field".
const OPTIONAL = [
  { key: 'start', label: 'Start date', has: (t) => !!t.start_date, focus: '#d-start' },
  { key: 'tags', label: 'Tags', has: (t) => t.tags.length > 0, focus: '#d-tag' },
  { key: 'effort', label: 'Effort', has: (t) => t.effort != null, focus: '#d-effort' },
  { key: 'live', label: 'Go-live', has: (t) => !!t.publish_date, focus: '#d-live' },
  { key: 'channel', label: 'Channel', has: (t) => !!t.channel, focus: '#d-channel' },
  { key: 'repeat', label: 'Repeats', has: (t) => !!t.recurrence, focus: '#d-repeat' },
  { key: 'deps', label: 'Waits for', has: () => d.blocked_by.length > 0 || d.blocking.length > 0, focus: '#d-dep' },
];
let shown = new Set();    // optional properties revealed for the open task
let shownFor = null;
let feedMode = 'comments';

function draw({ focusTitle = false, keep = true } = {}) {
  if (!pane || !d) return;
  const t = d.task;
  if (shownFor !== t.id) { shown = new Set(); shownFor = t.id; }
  const edit = canEdit();
  const active = keep && document.activeElement && pane.contains(document.activeElement) ? document.activeElement.id : null;
  const scroll = pane.querySelector('.pane-body') ? pane.querySelector('.pane-body').scrollTop : 0;
  const td = today();
  const openBlockers = d.blocked_by.filter((b) => !b.done);
  const projTasks = ctxProject.tasks;
  const show = (key, has) => has || shown.has(key);
  const mine = mineOnly();
  const optional = mine ? OPTIONAL.filter((o) => !BOARD_HIDES.includes(o.key)) : OPTIONAL;
  const opt = Object.fromEntries(OPTIONAL.map((o) => [o.key, optional.includes(o) && show(o.key, o.has(t))]));
  const cfs = (mine ? [] : d.fields || []).map((f) => ({ f, on: show(`cf:${f.id}`, (t.fields || {})[f.id] != null && (t.fields || {})[f.id] !== '' && !(Array.isArray((t.fields || {})[f.id]) && !(t.fields || {})[f.id].length)) }));
  const hidden = edit ? [...optional.filter((o) => !opt[o.key]).map((o) => ({ key: o.key, label: o.label })), ...cfs.filter((c) => !c.on).map((c) => ({ key: `cf:${c.f.id}`, label: c.f.name }))] : [];
  const comments = d.comments.length;
  render(pane, html`
  <header class="pane-head">
    <button type="button" class="pane-back" data-close aria-label="Back">${icon('chevron-left', 20)}<span>Back</span></button>
    ${edit || t.completed_at ? html`<button type="button" class="btn sm done-toggle${t.completed_at ? ' is-done' : ''}" data-toggle-done ${!edit ? raw('disabled') : ''} aria-pressed="${t.completed_at ? 'true' : 'false'}">${icon('check', 16)}<span>${t.completed_at ? 'Done' : 'Mark done'}</span></button>` : html`<span></span>`}
    <span class="pane-tools">
      ${edit ? html`<label class="icon-btn ghost" for="d-file" title="Attach a file">${icon('paperclip', 18)}<span class="sr">Attach a file</span></label><input id="d-file" class="sr" type="file" multiple data-file />` : ''}
      ${mine ? '' : html`<button type="button" class="icon-btn ghost" data-follow aria-pressed="${d.following ? 'true' : 'false'}" aria-label="${d.following ? 'Following: you get replies. Stop following' : 'Follow: get replies and changes'}" title="${d.following ? 'Following' : 'Follow'}">${icon(d.following ? 'bell-on' : 'bell', 18)}</button>`}
      <button type="button" class="icon-btn ghost" data-copy aria-label="Copy link to this task" title="Copy link">${icon('link', 18)}</button>
      <span class="menu"><button type="button" class="icon-btn ghost" data-more aria-label="More task actions" aria-haspopup="true" aria-expanded="false">${icon('more', 18)}</button></span>
      <button type="button" class="icon-btn ghost pane-x" data-close aria-label="Close task" title="Close (Esc)">${icon('x', 18)}</button>
    </span>
  </header>
  <div class="pane-body">
    <p class="crumbs">${mine ? html`<a href="/board" data-link>${icon('lock', 12)} My board</a>` : html`<a href="/p/${d.project.id}" data-link>${d.project.name}</a>`}${d.parent ? html`<span aria-hidden="true"> › </span><button type="button" class="linkish" data-open-task="${d.parent.id}">${d.parent.title}</button>` : ''}</p>
    ${t.trashed_at ? html`<p class="banner warn">This task is in the trash. ${['edit', 'manage'].includes(d.project.level) ? html`<button type="button" class="linkish" data-restore>Restore it</button>` : ''}</p>` : ''}
    ${openBlockers.length && !t.completed_at ? html`<p class="banner warn">${icon('block', 14)} Waiting for ${openBlockers.length === 1 ? `“${openBlockers[0].title}”` : `${openBlockers.length} tasks`}.</p>` : ''}
    <p class="pane-flash" role="status" data-flash></p>
    <h2 class="sr" id="pane-title">${t.title}</h2>
    ${edit ? html`<label class="sr" for="d-title">Task name</label><textarea id="d-title" class="pane-title${t.completed_at ? ' is-done' : ''}" rows="1" maxlength="300" data-field="title">${t.title}</textarea>`
      : html`<p class="pane-title ro${t.completed_at ? ' is-done' : ''}">${t.title}</p>`}
    ${t.completed_at ? html`<p class="done-note">${icon('check', 14)} Done by ${nameOf(t.completed_by)} ${fmtAgo(t.completed_at)}</p>` : ''}
    ${handoffBlock(d.asks, { under: lines.under })}
    ${!mine && t.effort_source === 'learned' && t.effort_basis ? html`<p class="hint size-note">${icon('pulse', 12)} Size learned from ${t.effort_basis}.${maySizeIt(t) ? ' Change it under Effort if this one is different.' : ''}</p>` : ''}
    ${!mine && edit && !t.completed_at && t.assignee === state.me.email && t.effort == null ? html`<div class="size-ask" role="group" aria-label="How big is this?"><p>${icon('pulse', 14)} <b>How big is this?</b> There’s no similar work to learn from yet, so you say; its dates follow from your workload.</p>
      <span class="ho-btns">${[[1, 'Small'], [3, 'Medium'], [5, 'Large'], [8, 'Extra large']].map(([n, l]) => html`<button type="button" class="btn sm" data-size="${n}">${l}</button>`)}</span></div>` : ''}
    ${mine && edit && !t.completed_at && !t.parent_id ? html`<p class="help-row"><button type="button" class="btn sm" data-ask-help>${icon('team', 16)} Ask for help</button><span class="hint">Bring people in: this card becomes a workflow you run.</span></p>` : ''}

    <div class="props" role="group" aria-label="Task details">
      ${mine ? '' : prop('Status', 'd-status', edit ? html`<span class="st-dot st-${t.status}" aria-hidden="true"></span><select id="d-status" class="input sel bare" data-field="status">${STATUSES.map((s) => html`<option value="${s}" ${t.status === s ? raw('selected') : ''}>${STATUS_LABEL[s]}</option>`)}</select>` : html`<span class="st-dot st-${t.status}" aria-hidden="true"></span>${STATUS_LABEL[t.status]}`)}
      ${mine ? '' : prop('Assignee', 'd-assignee', edit ? html`<div class="assignee">${t.assignee ? avatar(t.assignee, { size: 'sm' }) : ''}
        <input id="d-assignee" class="input bare" type="email" data-people data-pick="assignee" placeholder="${t.assignee ? nameOf(t.assignee) : 'Pick someone'}" value="" autocomplete="off" aria-describedby="d-assignee-now" />
        <span id="d-assignee-now" class="sr">${t.assignee ? `Assigned to ${nameOf(t.assignee)}` : 'No one'}</span>
        ${!t.assignee ? html`<button type="button" class="chip-btn" data-assign-me>Me</button>` : html`<button type="button" class="icon-btn xs" data-unassign aria-label="Remove the assignee">${icon('x', 14)}</button>`}</div>` : html`${t.assignee ? avatar(t.assignee, { size: 'sm' }) : ''}<span>${t.assignee ? nameOf(t.assignee) : 'No one'}</span>`)}
      ${prop('Due date', 'd-due', edit && !datesLocked(t) ? html`<input id="d-due" class="input date bare${t.due_date && t.due_date < td && !t.completed_at ? ' overdue' : ''}${t.due_date ? '' : ' no-date'}" type="date" data-field="due_date" value="${t.due_date || ''}" />
        ${t.due_date ? '' : html`<button type="button" class="chip-btn" data-due="0">Today</button><button type="button" class="chip-btn" data-due="1">Tomorrow</button>`}
` : html`${dueChip(t, { empty: true })}${datesLocked(t) && t.due_date ? html`<span class="hint">From ${nameOf(t.assignee).split(' ')[0]}’s workload</span>` : ''}`)}
      ${prop('Priority', 'd-priority', edit ? html`<select id="d-priority" class="input sel bare pr-${t.priority}" data-field="priority">${PRIORITIES.map((p) => html`<option value="${p}" ${t.priority === p ? raw('selected') : ''}>${PRIORITY_LABEL[p]}</option>`)}</select>` : PRIORITY_LABEL[t.priority])}
      ${!t.parent_id && (ctxProject.sections.length > 1 || (mine && ctxProject.sections.length)) ? prop(mine ? 'Column' : 'Section', 'd-section', edit ? html`<select id="d-section" class="input sel bare" data-field="section_id">${ctxProject.sections.map((s) => html`<option value="${s.id}" ${t.section_id === s.id ? raw('selected') : ''}>${s.name}</option>`)}</select>` : (ctxProject.sections.find((s) => s.id === t.section_id) || {}).name || '—') : ''}
      ${opt.start ? prop('Start date', 'd-start', edit ? html`<input id="d-start" class="input date bare" type="date" data-field="start_date" value="${t.start_date || ''}" ${t.due_date ? raw(`max="${t.due_date}"`) : ''} />` : t.start_date || '—') : ''}
      ${opt.effort ? prop('Effort', 'd-effort', edit && maySizeIt(t) ? html`<select id="d-effort" class="input sel bare" data-effort><option value="">Not sized</option>${EFFORT_SIZES.map((x) => html`<option value="${x.points}" ${t.effort === x.points ? raw('selected') : ''}>${effortLabel(x.points)}</option>`)}${t.effort != null && !EFFORT_SIZES.some((x) => x.points === t.effort) ? html`<option value="${t.effort}" selected>${effortLabel(t.effort)}</option>` : ''}</select>` : (t.effort != null ? effortLabel(t.effort) : 'Not sized')) : ''}
      ${opt.live ? prop('Go-live', 'd-live', edit ? html`<input id="d-live" class="input date bare" type="date" data-field="publish_date" value="${t.publish_date || ''}" />` : t.publish_date || '—') : ''}
      ${opt.channel ? prop('Channel', 'd-channel', edit ? html`<select id="d-channel" class="input sel bare" data-field="channel"><option value="">None</option>${CHANNELS.map((c) => html`<option value="${c}" ${t.channel === c ? raw('selected') : ''}>${CHANNEL_LABEL[c]}</option>`)}</select>` : (t.channel ? CHANNEL_LABEL[t.channel] : '—')) : ''}
      ${opt.repeat ? prop('Repeats', 'd-repeat', edit ? html`<select id="d-repeat" class="input sel bare" data-repeat>${['', ...FREQS].map((f) => html`<option value="${f}" ${(t.recurrence ? t.recurrence.freq : '') === f ? raw('selected') : ''}>${f ? describeRule({ freq: f, interval: 1 }) : 'Doesn’t repeat'}</option>`)}</select>` : (t.recurrence ? describeRule(t.recurrence) : 'Doesn’t repeat')) : ''}
      ${cfs.filter((c) => c.on).map(({ f }) => prop(f.name, `d-cf-${f.id}`, customEditor(f, (t.fields || {})[f.id], edit), { wide: f.type === 'multi' }))}
      ${opt.tags ? prop('Tags', 'd-tag', html`<div class="tags-edit">${t.tags.map((g) => html`<span class="tag">#${g}${edit ? html`<button type="button" class="tag-x" data-untag="${g}" aria-label="Remove tag ${g}">${icon('x', 12)}</button>` : ''}</span>`)}
        ${edit ? html`<form data-form="tag" class="inline-form"><label class="sr" for="d-tag">Add a tag</label><input id="d-tag" class="input bare" placeholder="Add tag" maxlength="40" autocomplete="off" /></form>` : t.tags.length ? '' : '—'}</div>`, { wide: true }) : ''}
      ${opt.deps ? prop('Waits for', 'd-dep', html`${d.blocked_by.length ? html`<ul class="deps">${d.blocked_by.map((b) => html`<li class="${b.done ? 'done' : ''}">${icon(b.done ? 'check' : 'block', 14)}${b.id ? html`<button type="button" class="linkish" data-open-task="${b.id}">${b.title}</button>` : html`<span>${b.title}</span>`}${edit && b.id ? html`<button type="button" class="icon-btn xs" data-undep="${b.id}" aria-label="Stop waiting for ${b.title}">${icon('x', 12)}</button>` : ''}</li>`)}</ul>` : ''}
        ${edit ? html`<label class="sr" for="d-dep">Add a task this one waits for</label><select id="d-dep" class="input sel bare sm" data-dep><option value="">${d.blocked_by.length ? 'Add another…' : 'Pick a task…'}</option>
          ${projTasks.filter((x) => x.id !== t.id && !x.completed_at && !d.blocked_by.some((b) => b.id === x.id)).slice(0, 200).map((x) => html`<option value="${x.id}">${x.title}</option>`)}</select>` : d.blocked_by.length ? '' : '—'}
        ${d.blocking.length ? html`<p class="hint">Holding up: ${d.blocking.map((b, i) => html`${i ? ', ' : ''}${b.id ? html`<button type="button" class="linkish" data-open-task="${b.id}">${b.title}</button>` : b.title}`)}</p>` : ''}`, { wide: true }) : ''}
      ${mine ? '' : peopleBlock(edit)}
      ${hidden.length ? html`<div class="prop wide add-prop-row"><span class="menu"><button type="button" class="chip-btn add-prop" data-add-prop aria-haspopup="true" aria-expanded="false">${icon('plus', 14)}<span>Add field</span></button></span></div>` : ''}
    </div>

    ${!mine && genericLinks().length ? html`<section class="pane-sec" aria-labelledby="h-links"><div class="sec-head"><h3 id="h-links">Linked</h3><span class="count-pill">${genericLinks().length}</span></div>
      <ul class="links">${genericLinks().map((l) => html`<li><span class="lk-type">${LINK_LABEL[l.type] || l.type}</span><a href="${l.url}" target="_blank" rel="noopener noreferrer">${l.title}<span class="sr"> (opens in a new tab)</span>${icon('external', 13)}</a>
        ${l.status ? html`<span class="lk-status">${l.status}</span>` : ''}${edit ? html`<button type="button" class="icon-btn xs" data-unlink="${l.id}" aria-label="Remove the link to ${l.title}">${icon('x', 12)}</button>` : ''}</li>`)}</ul></section>` : ''}

    <section class="pane-sec desc" aria-labelledby="h-desc"><div class="sec-head"><h3 id="h-desc">${mine ? 'Notes' : 'Description'}</h3>${edit && !pane.dataset.editingDesc && t.description ? html`<button type="button" class="linkish small" data-edit-desc>Edit</button>` : ''}</div>
      ${pane.dataset.editingDesc ? html`<form data-form="desc"><div class="rt-bar" role="toolbar" aria-label="Formatting">
          <button type="button" class="icon-btn xs" data-fmt="bold" aria-label="Bold">${icon('bold', 14)}</button>
          <button type="button" class="icon-btn xs" data-fmt="list" aria-label="Bulleted list">${icon('list', 14)}</button>
          <button type="button" class="icon-btn xs" data-fmt="num" aria-label="Numbered list">${icon('numbered', 14)}</button>
          <button type="button" class="icon-btn xs" data-fmt="link" aria-label="Link">${icon('link', 14)}</button></div>
        <label class="sr" for="d-desc">${mine ? 'Notes' : 'Description'}</label><textarea id="d-desc" class="input" rows="6" maxlength="20000">${t.description}</textarea>
        <p class="hint">**bold**, *italic*, “- ” for a list, and links.</p>
        <div class="row-end"><button type="button" class="btn sm" data-cancel-desc>Cancel</button><button class="btn sm primary">Save</button></div></form>`
      : t.description ? html`<div class="rich">${raw(renderRich(t.description, nameOf))}</div>` : edit ? html`<button type="button" class="desc-empty" data-edit-desc>${mine ? 'Add notes: links, ideas, what “done” looks like…' : 'Add the details people need: the goal, links, who to ask…'}</button>` : html`<p class="muted small">No description.</p>`}
    </section>

    ${t.parent_id || (mine && !d.subtasks.length) ? '' : html`<section class="pane-sec" aria-labelledby="h-sub"><div class="sec-head"><h3 id="h-sub">Subtasks</h3>${d.subtasks.length ? html`<span class="count-pill">${d.subtasks.filter((s) => s.completed_at).length}/${d.subtasks.length}</span>` : ''}</div>
      ${d.subtasks.length ? html`<ul class="subs">${d.subtasks.map((s) => html`<li class="${s.completed_at ? 'done' : ''}">${completeBtn(s, { disabled: !edit })}<button type="button" class="linkish sub-title" data-open-task="${s.id}">${s.title}</button>${dueChip(s)}${s.assignee ? avatar(s.assignee, { size: 'sm' }) : ''}</li>`)}</ul>` : ''}
      ${edit ? html`<form data-form="sub" class="inline-form add-line">${icon('plus', 16)}<label class="sr" for="d-sub">Add a subtask</label><input id="d-sub" class="input bare" placeholder="Add subtask" maxlength="300" autocomplete="off" /></form>` : d.subtasks.length ? '' : html`<p class="muted small">None.</p>`}
    </section>`}

    <section class="pane-sec" aria-labelledby="h-check"><div class="sec-head"><h3 id="h-check">Checklist</h3>${d.checklist.length ? html`<span class="count-pill">${d.checklist.filter((c) => c.done).length}/${d.checklist.length}</span>` : ''}
      ${edit && state.me.features && state.me.features.ai && (t.description || '').trim().length >= 20 ? html`<button type="button" class="linkish small ai-btn" data-ai-checklist>${icon('sparkle', 14)}<span>Suggest steps</span></button>` : ''}</div>
      ${d.checklist.length ? html`<ul class="checks">${d.checklist.map((c) => html`<li class="${c.done ? 'done' : ''}"><input type="checkbox" id="ck-${c.id}" data-check="${c.id}" ${c.done ? raw('checked') : ''} ${!edit ? raw('disabled') : ''} />
        <label for="ck-${c.id}">${c.text}</label>${edit ? html`<button type="button" class="icon-btn xs" data-uncheck-item="${c.id}" aria-label="Remove “${c.text}”">${icon('x', 12)}</button>` : ''}</li>`)}</ul>` : ''}
      ${edit ? html`<form data-form="check" class="inline-form add-line">${icon('plus', 16)}<label class="sr" for="d-check">Add a checklist item</label><input id="d-check" class="input bare" placeholder="Add item" maxlength="300" autocomplete="off" /></form>` : d.checklist.length ? '' : html`<p class="muted small">None.</p>`}
    </section>

    ${d.attachments.length ? html`<section class="pane-sec" aria-labelledby="h-files"><div class="sec-head"><h3 id="h-files">Files</h3><span class="count-pill">${d.attachments.length}</span></div>
      <ul class="files">${d.attachments.map((a) => html`<li>${/^image\//.test(a.content_type) ? html`<a href="/files/${a.id}" target="_blank" rel="noopener" class="thumb" data-preview><img src="/files/${a.id}" alt="" loading="lazy" /></a>` : html`<span class="thumb file" data-preview>${icon('file', 20)}</span>`}
        <span class="file-meta"><a href="/files/${a.id}${/^image\/|pdf/.test(a.content_type) ? '' : '?download'}" target="_blank" rel="noopener">${a.name}</a><small>${fmtSize(a.size)} · ${nameOf(a.uploaded_by).split(' ')[0]} · ${fmtAgo(a.created_at)}</small></span>
        ${edit ? html`<button type="button" class="icon-btn xs" data-unfile="${a.id}" aria-label="Remove ${a.name}">${icon('x', 12)}</button>` : ''}</li>`)}</ul></section>` : ''}

    ${mine ? html`<p class="hint mine-note">${icon('lock', 12)} Only you can see this task. Move it into a project (⋯ menu) to share it.</p>` : assetsSlot()}

    ${mine ? '' : html`<section class="pane-sec feed" aria-labelledby="h-feed"><div class="sec-head"><h3 id="h-feed" class="sr">Comments and activity</h3>
      <span class="seg sm" role="group" aria-label="Show">
        <button type="button" class="seg-btn" data-feed="comments" aria-pressed="${feedMode === 'comments' ? 'true' : 'false'}">Comments${comments ? ` ${comments}` : ''}</button>
        <button type="button" class="seg-btn" data-feed="all" aria-pressed="${feedMode === 'all' ? 'true' : 'false'}">All activity</button></span>
      <span class="spacer"></span>
      ${state.me.features && state.me.features.ai && comments >= 4 ? html`<button type="button" class="linkish small ai-btn" data-ai-thread>${icon('sparkle', 14)}<span>Summarise</span></button>` : ''}</div>
      ${feedItems().length ? html`<ol class="feed-list">${feedItems().map((it) => it.c ? commentItem(it.c) : html`<li class="act">${avatar(it.a.actor, { size: 'xs' })}<span><b>${nameOf(it.a.actor).split(' ')[0]}</b> ${ACTIVITY[it.a.action] ? ACTIVITY[it.a.action](it.a) : it.a.action} · <time datetime="${it.a.created_at}">${fmtAgo(it.a.created_at)}</time></span></li>`)}</ol>`
        : html`<p class="muted small feed-empty">${feedMode === 'comments' ? 'No comments yet. Ask a question, or @mention someone to bring them in.' : 'Nothing yet.'}</p>`}
      ${t.trashed_at || d.watching_only ? '' : html`<form data-form="comment" class="composer"><label for="d-comment" class="sr">Write a comment</label>
        <div class="mention-wrap"><textarea id="d-comment" class="input" rows="2" maxlength="10000" placeholder="Comment, or @mention someone" aria-describedby="d-comment-hint"></textarea>
        <ul class="mention-list" role="listbox" id="mention-list" hidden></ul></div>
        <div class="row-end"><span class="hint" id="d-comment-hint">${navigator.platform && /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}+Enter to send</span><button class="btn sm primary">Comment</button></div></form>`}
    </section>`}
  </div>`);
  const ta = pane.querySelector('#d-title');
  if (ta) autoGrow(ta);
  mountTaskAssets(pane.querySelector('[data-int-assets]'), d, edit && !t.trashed_at, refresh); // js/integrations.js
  pane.querySelector('.pane-body').scrollTop = scroll;
  if (focusTitle) (ta || pane.querySelector('.pane-x')).focus();
  else if (active && pane.querySelector(`#${CSS.escape(active)}`)) pane.querySelector(`#${CSS.escape(active)}`).focus();
}

/** Reveal an optional property ("+ Add field") and put the cursor in it. */
function reveal(key) {
  shown.add(key);
  draw({ keep: false });
  const o = OPTIONAL.find((x) => x.key === key);
  const el = pane.querySelector(o ? o.focus : `#d-cf-${CSS.escape(key.slice(3))}, #d-cf-${CSS.escape(key.slice(3))}-0`);
  if (el) requestAnimationFrame(() => el.isConnected && el.focus());
}

/** Linked items shown in the generic "Linked" list. Asset Library assets have their own richer section
 * (src/integrations/, the Asset Library integration), so they are left out here and never show twice. */
const genericLinks = () => (d.links || []).filter((l) => l.type !== 'asset');

/** A custom field's editor in the panel (or its value, read-only). */
function customEditor(f, v, edit) {
  const id = `d-cf-${f.id}`;
  if (!edit) return fieldText(f, v, nameOf) || '—';
  if (f.type === 'select') return html`<select id="${id}" class="input sel" data-cfield="${f.id}"><option value="">—</option>${f.options.map((o) => html`<option ${v === o ? raw('selected') : ''}>${o}</option>`)}</select>`;
  if (f.type === 'multi') { const have = new Set(Array.isArray(v) ? v : []); return html`<div class="multi" id="${id}">${f.options.map((o, i) => html`<label class="check small"><input type="checkbox" data-cmulti="${f.id}" value="${o}" id="${id}-${i}" ${have.has(o) ? raw('checked') : ''} /> ${o}</label>`)}</div>`; }
  if (f.type === 'date') return html`<input id="${id}" class="input date" type="date" data-cfield="${f.id}" value="${v || ''}" />`;
  if (f.type === 'number') return html`<input id="${id}" class="input" type="number" step="any" data-cfield="${f.id}" value="${v ?? ''}" />`;
  if (f.type === 'person') return html`<div class="assignee">${v ? avatar(v, { size: 'sm' }) : ''}<input id="${id}" class="input bare" type="email" data-people data-pick="cf" data-fid="${f.id}" placeholder="${v ? nameOf(v) : 'Pick someone'}" autocomplete="off" />${v ? html`<button type="button" class="icon-btn sm" data-cf-clear="${f.id}" aria-label="Clear ${f.name}">${icon('x', 14)}</button>` : ''}</div>`;
  return html`<input id="${id}" class="input" data-cfield="${f.id}" value="${v || ''}" maxlength="500" />`;
}

function prop(label, id, content, { wide = false } = {}) {
  // A real <label for> names the control (screen readers, and a click on the label focuses it).
  return html`<div class="prop${wide ? ' wide' : ''}"><label class="prop-l" id="${id}-l" for="${id}">${label}</label><div class="prop-v">${content}</div></div>`;
}
function feedItems() {
  const items = d.comments.map((c) => ({ at: c.created_at, c }));
  if (feedMode === 'all') for (const a of d.activity) items.push({ at: a.created_at, a });
  return items.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}
function commentItem(c) {
  const mine = c.author_email === state.me.email;
  const reactions = Object.entries(c.reactions || {});
  return html`<li class="comment" id="c-${c.id}">${avatar(c.author_email)}<div class="c-body">
    <p class="c-head"><b>${nameOf(c.author_email)}</b> <time datetime="${c.created_at}">${fmtAgo(c.created_at)}</time>${c.edited_at ? html` <span class="muted small">(edited)</span>` : ''}</p>
    <div class="rich">${raw(renderRich(c.body, nameOf))}</div>
    <div class="reacts">${reactions.map(([emoji, who]) => html`<button type="button" class="react${who.includes(state.me.email) ? ' mine' : ''}" data-react="${c.id}" data-emoji="${emoji}" aria-pressed="${who.includes(state.me.email) ? 'true' : 'false'}" title="${who.map(nameOf).join(', ')}" aria-label="${emoji} ${who.length}: ${who.map(nameOf).join(', ')}">${emoji} ${who.length}</button>`)}
      <span class="menu"><button type="button" class="react add" data-react-menu="${c.id}" aria-label="Add a reaction" aria-haspopup="true" aria-expanded="false">${icon('smile', 14)}</button></span>
      ${mine ? html`<button type="button" class="linkish small" data-edit-comment="${c.id}">Edit</button><button type="button" class="linkish small" data-trash-comment="${c.id}">Remove</button>`
        : d.project.level === 'manage' ? html`<button type="button" class="linkish small" data-trash-comment="${c.id}">Remove</button>` : ''}</div></div></li>`;
}
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`; }

/** My board → a project: the card becomes a normal task there (the team can see it; it stays assigned to you). */
function moveToProjectDialog() {
  const t = d.task;
  const projects = ((state.ws && state.ws.projects) || []).filter((p) => !p.is_personal && !p.archived_at && ['edit', 'manage'].includes(p.level));
  if (!projects.length) { toast('There’s no project you can add tasks to yet.', { error: true }); return; }
  const { el, close } = dialog({ title: 'Move to a project', body: html`<form data-f>
    <div class="field"><label for="mv-proj">Project</label><select id="mv-proj" class="input sel" required>${projects.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></div>
    <p class="hint">It leaves your board and becomes a task in that project: its people can see it, and it stays assigned to you.</p>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Move</button></div></form>` });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pid = el.querySelector('#mv-proj').value;
    const name = (projects.find((p) => p.id === pid) || {}).name || 'the project';
    try {
      const r = await api(`tasks/${t.id}/move`, { method: 'POST', body: { project_id: pid } });
      close();
      closeTask();
      changed('task-moved', r.task);
      toast(`Moved to ${name}.`, { action: { label: 'Open', run: () => location.assign(`/p/${pid}?task=${t.id}`) } });
    } catch (err) { toast(err.message, { error: true }); }
  });
}

// ---------------------------------------------------------------- saving

async function save(patch, { reload = false } = {}) {
  const t = d.task;
  const before = JSON.parse(JSON.stringify(t));
  // Work going to someone else: how big it is and when it's needed, then the system shows when they can really finish
  // (src/fit.js). Outside my line they're asked (nothing is theirs until they say yes); under me it's theirs, due on the
  // date their workload gives. Nobody picks the date.
  if ('assignee' in patch && patch.assignee && patch.assignee !== state.me.email && !patch.effort_set) {
    const asking = !(await canGive(patch.assignee));
    const v = await fitDialog({ task: t, to: patch.assignee, mode: asking ? 'ask' : 'assign' });
    if (!v) { draw(); return null; }
    const ask = !(await canGive(v.to));
    // No size from whoever hands it over: the person doing it sizes it (src/asks.js maySize).
    const body = ask ? { assignee: v.to, due_date: v.needed, ask_note: v.note } : { assignee: v.to, due_date: v.needed };
    try {
      const r = await api(`tasks/${t.id}`, { method: 'PATCH', body, headers: { 'x-quiet-ask': '1' } });
      if ((r.asked || []).length) toast(`Asked ${nameOf(v.to)} for help. It’s theirs once they say yes.`);
      else toast(`${nameOf(v.to)} has it. They’ll size it, and the workload check tells you if it can’t make ${v.needed || 'its date'}.`);
      if (r.task) changed('task', r.task);
      await refresh();
    } catch (e) { toast(e.message, { error: true }); draw(); }
    return null;
  }
  Object.assign(t, patch.fields ? { ...patch, fields: { ...(t.fields || {}), ...patch.fields } } : patch);
  if ('status' in patch) t.completed_at = patch.status === 'done' ? new Date().toISOString() : null;
  draw();
  try {
    const r = await api(`tasks/${t.id}`, { method: 'PATCH', body: patch });
    if (d && d.task.id === r.task.id) Object.assign(d.task, r.task);
    changed('task', r.task);
    if (r.next) { changed('task', r.next); toast(`Next one added for ${r.next.due_date || 'later'}.`); }
    if (reload || 'status' in patch || 'assignee' in patch) await refresh();
    else draw();
    return r;
  } catch (e) {
    if (d && d.task.id === before.id) { Object.assign(d.task, before); draw(); }
    toast(e.message, { error: true });
    return null;
  }
}
async function refresh() {
  if (!d) return;
  const id = d.task.id;
  try {
    const nd = await api(`tasks/${id}`);
    if (!d || d.task.id !== id) return;
    d = nd;
    learnNames(d.names);
    draw();
  } catch { /* keep what we have */ }
}
async function act(fn, ok) {
  try { await fn(); if (ok) toast(ok); await refresh(); changed('task-detail', d && d.task); } catch (e) { toast(e.message, { error: true }); }
}

// ---------------------------------------------------------------- events

function onKey(e) {
  // As a dialog, Tab stays inside it.
  if (e.key === 'Tab' && pane && pane.classList.contains('as-dialog')) {
    const f = [...pane.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter((x) => x.offsetParent !== null);
    if (f.length) {
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === pane)) { e.preventDefault(); last.focus(); return; }
      if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); return; }
    }
  }
  if (e.key === 'Escape') {
    if (e.defaultPrevented) return; // a menu or the mention list inside the panel handled it
    if (e.target.closest('.mention-wrap') && !$('#mention-list', pane).hidden) return;
    if (e.target.id === 'd-desc') { delete pane.dataset.editingDesc; draw(); return; }
    e.preventDefault();
    closeTask();
    return;
  }
  if (e.target.id === 'd-title' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  if (e.target.id === 'd-comment') mentionKeys(e);
  if (e.target.id === 'd-comment' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.target.form.requestSubmit(); }
}

async function onClick(e) {
  const b = (sel) => e.target.closest(sel);
  if (b('[data-close]')) return closeTask();
  if (b('[data-toggle-done]')) {
    const done = !d.task.completed_at;
    const r = await save({ status: done ? 'done' : 'todo' });
    if (r && done) toast(`“${d.task.title}” done.`, { action: { label: 'Undo', run: () => save({ status: 'todo' }) } });
    return;
  }
  const comp = b('[data-complete]');
  if (comp) { const s = d.subtasks.find((x) => x.id === comp.dataset.complete); return act(() => api(`tasks/${s.id}`, { method: 'PATCH', body: { status: s.completed_at ? 'todo' : 'done' } })); }
  if (b('[data-follow]')) return act(() => api(`tasks/${d.task.id}/followers`, { method: 'POST', body: { follow: !d.following } }), d.following ? 'You stopped following this task.' : 'You’ll get replies and changes.');
  if (b('[data-copy]')) { try { await navigator.clipboard.writeText(`${location.origin}/t/${d.task.id}`); toast('Link copied.'); } catch { toast('Couldn’t copy the link.', { error: true }); } return; }
  const more = b('[data-more]');
  if (more) {
    return popMenu(more, [
      canEdit() && mineOnly() && !d.task.parent_id && { label: 'Move to a project…', run: () => moveToProjectDialog() },
      canEdit() && { label: 'Move to trash', danger: true, run: async () => {
        const t = d.task;
        await api(`tasks/${t.id}/trash`, { method: 'POST' });
        changed('task-trashed', t);
        closeTask();
        toast(`“${t.title}” moved to the trash.`, { action: { label: 'Undo', run: async () => { await api(`tasks/${t.id}/restore`, { method: 'POST' }); changed('task-restored', t); } } });
      } },
      { label: 'Copy link', run: async () => { await navigator.clipboard.writeText(`${location.origin}/t/${d.task.id}`); toast('Link copied.'); } },
    ].filter(Boolean));
  }
  if (b('[data-restore]')) return act(async () => { await api(`tasks/${d.task.id}/restore`, { method: 'POST' }); changed('task-restored', d.task); }, 'Restored.');
  const sz = b('[data-size]');
  if (sz) return save({ effort: Number(sz.dataset.size) });
  if (b('[data-ask-help]')) return askForHelpDialog(d.task, { go: (to) => { closeTask(); history.pushState(null, '', to); window.dispatchEvent(new PopStateEvent('popstate')); } });
  const askBtn = b('[data-ask]');
  if (askBtn) {
    const a = d.asks.find((x) => x.id === askBtn.dataset.askId);
    if (a && (await runAsk(askBtn, a))) await refresh();
    return;
  }
  if (b('[data-assign-me]')) return save({ assignee: state.me.email });
  if (b('[data-unassign]')) return save({ assignee: null });
  const due = b('[data-due]');
  if (due) return save({ due_date: addDays(today(), Number(due.dataset.due)) });
  const untag = b('[data-untag]');
  if (untag) return save({ tags: d.task.tags.filter((g) => g !== untag.dataset.untag) });
  const undep = b('[data-undep]');
  if (undep) return act(() => api(`tasks/${d.task.id}/deps`, { method: 'POST', body: { blocked_by: undep.dataset.undep, on: false } }));
  const unf = b('[data-unfollow]');
  if (unf) return act(() => api(`tasks/${d.task.id}/followers`, { method: 'POST', body: { remove: [unf.dataset.unfollow] } }));
  const fm = b('[data-feed]');
  if (fm) { feedMode = fm.dataset.feed; draw({ keep: false }); const again = pane.querySelector(`[data-feed="${feedMode}"]`); if (again) again.focus(); return; }
  const addp = b('[data-add-prop]');
  if (addp) {
    const t = d.task;
    const opts = [...OPTIONAL.filter((o) => !(o.has(t) || shown.has(o.key))).map((o) => ({ key: o.key, label: o.label })),
      ...(d.fields || []).filter((f) => !shown.has(`cf:${f.id}`) && ((t.fields || {})[f.id] == null || (t.fields || {})[f.id] === '')).map((f) => ({ key: `cf:${f.id}`, label: f.name }))];
    return popMenu(addp, opts.map((o) => ({ label: o.label, run: () => reveal(o.key) })));
  }
  const open = b('[data-open-task]');
  if (open) return openTask(open.dataset.openTask);
  const unlink = b('[data-unlink]');
  if (unlink) return act(() => api(`links/${unlink.dataset.unlink}/remove`, { method: 'POST' }), 'Link removed.');
  const cfc = b('[data-cf-clear]');
  if (cfc) return save({ fields: { [cfc.dataset.cfClear]: null } }, { reload: true });
  if (b('[data-ai-checklist]')) return aiChecklist(b('[data-ai-checklist]'));
  if (b('[data-ai-thread]')) return aiThread(b('[data-ai-thread]'));
  if (b('[data-edit-desc]')) { pane.dataset.editingDesc = '1'; draw(); const ta = $('#d-desc', pane); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return; }
  if (b('[data-cancel-desc]')) { delete pane.dataset.editingDesc; draw(); return; }
  const fmt = b('[data-fmt]');
  if (fmt) return format($('#d-desc', pane), fmt.dataset.fmt);
  const unc = b('[data-uncheck-item]');
  if (unc) return act(() => api(`checklist/${unc.dataset.uncheckItem}`, { method: 'PATCH', body: { archive: true } }));
  const unfile = b('[data-unfile]');
  if (unfile) { if (await confirmDialog({ title: 'Remove this file?', text: 'It leaves the task. It isn’t deleted from storage.', yes: 'Remove' })) act(() => api(`attachments/${unfile.dataset.unfile}/trash`, { method: 'POST' }), 'File removed.'); return; }
  const react = b('[data-react]');
  if (react) { const on = react.getAttribute('aria-pressed') !== 'true'; return act(() => api(`comments/${react.dataset.react}/reactions`, { method: 'POST', body: { emoji: react.dataset.emoji, on } })); }
  const rm = b('[data-react-menu]');
  if (rm) return popMenu(rm, (state.me.reactions || ['👍']).map((emoji) => ({ label: emoji, run: () => act(() => api(`comments/${rm.dataset.reactMenu}/reactions`, { method: 'POST', body: { emoji, on: true } })) })));
  const ec = b('[data-edit-comment]');
  if (ec) {
    const c = d.comments.find((x) => x.id === ec.dataset.editComment);
    const body = await askText({ title: 'Edit comment', label: 'Comment', value: c.body, max: 10000 });
    if (body) act(() => api(`comments/${c.id}`, { method: 'PATCH', body: { body } }));
    return;
  }
  const tc = b('[data-trash-comment]');
  if (tc) { if (await confirmDialog({ title: 'Remove this comment?', text: 'It disappears from the task.', yes: 'Remove' })) act(() => api(`comments/${tc.dataset.trashComment}`, { method: 'PATCH', body: { trash: true } })); return; }
  const opt = b('[data-mention]');
  if (opt) { pickMention(opt.dataset.mention); }
}

function onChangeEvt(e) {
  const el = e.target;
  if (el.dataset.field === 'title') { const v = el.value.trim(); if (v && v !== d.task.title) save({ title: v }); else el.value = d.task.title; return; }
  if (el.dataset.field) { save({ [el.dataset.field]: el.value || null }); return; }
  if (el.dataset.repeat !== undefined) { save({ recurrence: el.value ? { freq: el.value, interval: 1 } : null }); return; }
  if (el.dataset.effort !== undefined) { save({ effort: el.value === '' ? null : Number(el.value) }); return; }
  if (el.dataset.cfield) {
    const f = d.fields.find((x) => x.id === el.dataset.cfield);
    const v = el.value.trim() === '' ? null : f.type === 'number' ? Number(el.value) : el.value.trim();
    save({ fields: { [f.id]: v } }, { reload: true });
    return;
  }
  if (el.dataset.cmulti) { const fid = el.dataset.cmulti; save({ fields: { [fid]: [...pane.querySelectorAll(`[data-cmulti="${CSS.escape(fid)}"]:checked`)].map((x) => x.value) } }, { reload: true }); return; }
  if (el.dataset.dep !== undefined && el.value) { act(() => api(`tasks/${d.task.id}/deps`, { method: 'POST', body: { blocked_by: el.value, on: true } })); return; }
  if (el.dataset.check) { act(() => api(`checklist/${el.dataset.check}`, { method: 'PATCH', body: { done: el.checked } })); return; }
  if (el.dataset.file !== undefined && el.files.length) upload([...el.files]);
}

function onInput(e) {
  if (e.target.id === 'd-title') autoGrow(e.target);
  if (e.target.id === 'd-comment') mentionSuggest(e.target);
}

function onPeople(e) {
  const el = e.target;
  const { email, name } = e.detail || {};
  if (!email) return;
  if (name) state.names.set(email, name);
  if (el.dataset.pick === 'assignee') save({ assignee: email, assignee_name: name });
  if (el.dataset.pick === 'cf') save({ fields: { [el.dataset.fid]: email } }, { reload: true });
  if (el.dataset.pick === 'follower') act(() => api(`tasks/${d.task.id}/followers`, { method: 'POST', body: { add: [email], role: 'follower', names: name ? [{ email, name }] : [] } }), `${name || email} is following this task.`);
  if (el.dataset.pick === 'contributor') {
    const who = name || email;
    let asked = false;
    act(async () => {
      const r = await api(`tasks/${d.task.id}/followers`, { method: 'POST', body: { add: [email], role: 'contributor', names: name ? [{ email, name }] : [] } });
      asked = !!(r.asked && r.asked.length);
      toast(asked ? `${who} was asked to help. They can accept, pass it on or decline.` : `${who} is a contributor.`);
    });
  }
}

async function onSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const kind = form.dataset.form;
  const input = form.querySelector('input, textarea');
  if (kind === 'tag') { const v = input.value.trim().replace(/^#/, ''); if (v) { await save({ tags: [...new Set([...d.task.tags, v.toLowerCase()])] }); $('#d-tag', pane) && $('#d-tag', pane).focus(); } return; }
  if (kind === 'sub') {
    const v = input.value.trim();
    if (!v) return;
    input.value = '';
    await act(() => api('tasks', { method: 'POST', body: { parent_id: d.task.id, title: v } }));
    const again = $('#d-sub', pane); if (again) again.focus();
    return;
  }
  if (kind === 'check') {
    const v = input.value.trim();
    if (!v) return;
    input.value = '';
    await act(() => api(`tasks/${d.task.id}/checklist`, { method: 'POST', body: { text: v } }));
    const again = $('#d-check', pane); if (again) again.focus();
    return;
  }
  if (kind === 'desc') { const v = $('#d-desc', pane).value; delete pane.dataset.editingDesc; await save({ description: v }); return; }
  if (kind === 'comment') {
    let body = $('#d-comment', pane).value.trim();
    if (!body) return;
    for (const [label, email] of mentions) body = body.split(label).join(`@{${email}}`);
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const c = await api(`tasks/${d.task.id}/comments`, { method: 'POST', body: { body } });
      mentions.clear();
      d.comments.push(c);
      draw({ keep: false });
      const list = pane.querySelector('.feed-list');
      if (list && list.lastElementChild) list.lastElementChild.scrollIntoView({ block: 'nearest' });
      $('#d-comment', pane).focus();
      if (c.mentioned && c.mentioned.length) toast(`${c.mentioned.map(nameOf).join(', ')} will see it in their Inbox.`);
      changed('task-detail', d.task);
    } catch (err) { toast(err.message, { error: true }); btn.disabled = false; }
  }
}

async function upload(files) {
  if (!canEdit()) return;
  for (const f of files) {
    if (f.size > 25 * 1024 * 1024) { toast(`${f.name} is over 25 MB.`, { error: true }); continue; }
    try {
      toast(`Uploading ${f.name}…`, { ms: 2000 });
      await api(`tasks/${d.task.id}/attachments`, { method: 'POST', raw: f, headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name) } });
    } catch (e) { toast(e.message, { error: true }); }
  }
  await refresh();
  changed('task-detail', d && d.task);
}

/** Toolbar: wrap the selection in ** **, or make lines a list, or add a link. */
function format(ta, kind) {
  const [s, e] = [ta.selectionStart, ta.selectionEnd];
  const sel = ta.value.slice(s, e);
  let out = sel;
  if (kind === 'bold') out = `**${sel || 'bold text'}**`;
  if (kind === 'list') out = (sel || 'Item').split('\n').map((l) => `- ${l.replace(/^[-*]\s+/, '')}`).join('\n');
  if (kind === 'num') out = (sel || 'Item').split('\n').map((l, i) => `${i + 1}. ${l.replace(/^\d+[.)]\s+/, '')}`).join('\n');
  if (kind === 'link') out = `[${sel || 'link text'}](https://)`;
  const before = ta.value.slice(0, s);
  const needsLine = (kind === 'list' || kind === 'num') && before && !before.endsWith('\n');
  ta.setRangeText((needsLine ? '\n' : '') + out, s, e, 'end');
  ta.focus();
}

// ---------------------------------------------------------------- @mentions

/** The task's project: its people (for @mentions), sections and tasks (for "Waits for"). From the open project page
 * when it is the same project, otherwise read once. */
async function loadContext() {
  if (!d) return;
  const pid = d.project.id;
  if (P.data && P.data.project.id === pid) {
    ctxProject = { id: pid, people: P.data.people, sections: P.data.sections, tasks: P.top() };
    return;
  }
  if (ctxProject.id === pid) return;
  try {
    const pd = await api(`projects/${pid}`);
    for (const p of pd.people) if (p.name) state.names.set(p.email, p.name);
    ctxProject = { id: pid, people: pd.people, sections: pd.sections, tasks: pd.tasks.filter((t) => !t.parent_id) };
  } catch { ctxProject = { id: pid, people: [], sections: [], tasks: [] }; }
}
async function ensurePeople() { await loadContext(); people = ctxProject.people.filter((p) => p.email !== state.me.email); }
let mentionStart = -1;
let mentionActive = 0;
async function mentionSuggest(ta) {
  const upto = ta.value.slice(0, ta.selectionStart);
  const m = upto.match(/(^|\s)@([\p{L}.'-]{0,30})$/u);
  const list = $('#mention-list', pane);
  if (!m) { list.hidden = true; ta.removeAttribute('aria-activedescendant'); ta.setAttribute('aria-expanded', 'false'); return; }
  await ensurePeople();
  mentionStart = upto.length - m[2].length - 1;
  const q = m[2].toLowerCase();
  const found = people.filter((p) => nameOf(p.email).toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || p.email.startsWith(q)).slice(0, 6);
  if (!found.length) { list.hidden = true; return; }
  mentionActive = 0;
  render(list, html`${found.map((p, i) => html`<li role="option" id="mo-${i}" data-mention="${p.email}" aria-selected="${i === 0 ? 'true' : 'false'}">${avatar(p.email, { size: 'xs' })}<span>${nameOf(p.email)}</span></li>`)}`);
  list.hidden = false;
  ta.setAttribute('role', 'combobox');
  ta.setAttribute('aria-controls', 'mention-list');
  ta.setAttribute('aria-expanded', 'true');
  ta.setAttribute('aria-activedescendant', 'mo-0');
}
function mentionKeys(e) {
  const list = $('#mention-list', pane);
  if (!list || list.hidden) return;
  const opts = $$('[role=option]', list);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    mentionActive = (mentionActive + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
    opts.forEach((o, i) => o.setAttribute('aria-selected', i === mentionActive ? 'true' : 'false'));
    e.target.setAttribute('aria-activedescendant', `mo-${mentionActive}`);
  } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    pickMention(opts[mentionActive].dataset.mention);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    list.hidden = true;
  }
}
function pickMention(email) {
  const ta = $('#d-comment', pane);
  const label = `@${nameOf(email)}`;
  mentions.set(label, email);
  ta.setRangeText(`${label} `, mentionStart, ta.selectionStart, 'end');
  $('#mention-list', pane).hidden = true;
  ta.setAttribute('aria-expanded', 'false');
  ta.removeAttribute('aria-activedescendant');
  ta.focus();
}

// ---------------------------------------------------------------- AI help (a preview the person accepts)

async function aiChecklist(btn) {
  btn.disabled = true;
  const id = d.task.id;
  try {
    const r = await api('ai/checklist', { method: 'POST', body: { task_id: id } });
    const { el, close } = dialog({ title: 'Suggested steps', body: html`<p class="ai-mark">${icon('sparkle', 14)} AI draft from the brief. Check them: untick what you don’t want, then add.</p>
      <form><fieldset class="ai-items"><legend class="sr">Steps</legend>${r.items.map((it, i) => html`<label class="check"><input type="checkbox" value="${i}" checked /> <span>${it}</span></label>`)}</fieldset>
      <div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn" data-as="sub">Add as subtasks</button><button class="btn primary">Add to checklist</button></div></form>` });
    const chosen = () => [...el.querySelectorAll('input:checked')].map((x) => r.items[Number(x.value)]);
    el.querySelector('[data-no]').addEventListener('click', close);
    el.querySelector('form').addEventListener('submit', async (e) => { e.preventDefault(); const items = chosen(); close(); if (items.length) await act(() => api(`tasks/${id}/checklist`, { method: 'POST', body: { items } }), `Added ${items.length} to the checklist.`); });
    const sub = el.querySelector('[data-as]');
    if (d.task.parent_id) sub.remove();
    else sub.addEventListener('click', async () => { const items = chosen(); close(); await act(async () => { for (const title of items) await api('tasks', { method: 'POST', body: { parent_id: id, title } }); }, `Added ${items.length} subtasks.`); });
  } catch (e) { toast(e.message, { error: true }); }
  if (btn.isConnected) btn.disabled = false;
}

async function aiThread(btn) {
  btn.disabled = true;
  try {
    const r = await api('ai/thread', { method: 'POST', body: { task_id: d.task.id } });
    dialog({ title: 'The thread so far', body: html`<p class="ai-mark">${icon('sparkle', 14)} AI draft from ${r.comments} comments. It can be wrong: the comments are the record.</p><ul class="ai-summary">${r.summary.map((l) => html`<li>${l}</li>`)}</ul>` });
  } catch (e) { toast(e.message, { error: true }); }
  if (btn.isConnected) btn.disabled = false;
}

// ---------------------------------------------------------------- presence-lite

function startPoll() {
  stopPoll();
  poll = setInterval(async () => {
    if (!d || document.hidden) return;
    const id = d.task.id;
    try {
      const nd = await api(`tasks/${id}`);
      if (!d || d.task.id !== id) return;
      const theirs = nd.task.updated_at !== d.task.updated_at && nd.task.updated_by && nd.task.updated_by !== state.me.email;
      const newComments = nd.comments.length !== d.comments.length;
      if (!theirs && !newComments) return;
      const editing = pane.dataset.editingDesc || (document.activeElement && pane.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && document.activeElement.value);
      learnNames(nd.names);
      if (!editing) { d = nd; draw(); }
      const who = nd.task.updated_by && nd.task.updated_by !== state.me.email ? nd.task.updated_by : null;
      const flash = pane.querySelector('[data-flash]');
      if (flash && who) render(flash, html`${avatar(who, { size: 'xs' })}<span>${nameOf(who).split(' ')[0]} updated this just now${editing ? '. Save your change to see theirs.' : '.'}</span>`);
      changed('task', nd.task);
    } catch { /* next time */ }
  }, 20000);
}
function stopPoll() { if (poll) clearInterval(poll); poll = null; }

// Keep the panel in step with changes made elsewhere (board drag, list edits).
onChange((what, t) => { if (what === 'task' && d && t && t.id === d.task.id && t.updated_at !== d.task.updated_at) { Object.assign(d.task, t); draw(); } });
