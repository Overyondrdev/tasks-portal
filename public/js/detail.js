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

let pane = null;
let d = null;             // GET /api/tasks/:id
let opener = null;
let poll = null;
let people = [];          // who can be @mentioned (the project's people)
let ctxProject = { id: null, people: [], sections: [], tasks: [] };
let onCloseCb = null;
const mentions = new Map(); // "@Name" → email, for the comment being written

const ACTIVITY = {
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
export async function openTask(id, { from = document.activeElement, onClose } = {}) {
  opener = from && from !== document.body ? from : opener;
  onCloseCb = onClose || onCloseCb;
  if (!pane) {
    pane = document.createElement('aside');
    pane.className = 'pane';
    pane.id = 'task-pane';
    pane.setAttribute('aria-labelledby', 'pane-title');
    pane.tabIndex = -1;
    render(pane, html`<div class="pane-load"><div class="spinner" role="status" aria-label="Loading the task"></div></div>`);
    document.body.append(pane);
    document.documentElement.classList.add('pane-open');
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
  document.documentElement.classList.remove('pane-open');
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

// ---------------------------------------------------------------- drawing

function draw({ focusTitle = false, keep = true } = {}) {
  if (!pane || !d) return;
  const t = d.task;
  const edit = canEdit();
  const active = keep && document.activeElement && pane.contains(document.activeElement) ? document.activeElement.id : null;
  const scroll = pane.querySelector('.pane-body') ? pane.querySelector('.pane-body').scrollTop : 0;
  const td = today();
  const openBlockers = d.blocked_by.filter((b) => !b.done);
  const projTasks = ctxProject.tasks;
  render(pane, html`
  <header class="pane-head">
    ${edit || t.completed_at ? html`<button type="button" class="btn sm done-toggle${t.completed_at ? ' is-done' : ''}" data-toggle-done ${!edit ? raw('disabled') : ''}>${icon('check', 16)}<span>${t.completed_at ? 'Done' : 'Mark done'}</span></button>` : html`<span></span>`}
    <span class="pane-tools">
      <button type="button" class="icon-btn" data-follow aria-pressed="${d.following ? 'true' : 'false'}" aria-label="${d.following ? 'Following: you get replies. Stop following' : 'Follow: get replies and changes'}" title="${d.following ? 'Following' : 'Follow'}">${icon(d.following ? 'bell-on' : 'bell')}</button>
      <button type="button" class="icon-btn" data-copy aria-label="Copy link to this task" title="Copy link">${icon('link')}</button>
      <span class="menu"><button type="button" class="icon-btn" data-more aria-label="More task actions" aria-haspopup="true" aria-expanded="false">${icon('more')}</button></span>
      <button type="button" class="icon-btn" data-close aria-label="Close task">${icon('x')}</button>
    </span>
  </header>
  <div class="pane-body">
    <p class="crumbs"><a href="/p/${d.project.id}" data-link>${d.project.is_personal ? 'My own tasks' : d.project.name}</a>${d.parent ? html` › <button type="button" class="linkish" data-open-task="${d.parent.id}">${d.parent.title}</button>` : ''}</p>
    ${t.trashed_at ? html`<p class="banner warn">This task is in the trash. ${['edit', 'manage'].includes(d.project.level) ? html`<button type="button" class="linkish" data-restore>Restore it</button>` : ''}</p>` : ''}
    ${t.completed_at ? html`<p class="banner ok">${icon('check', 14)} Done by ${nameOf(t.completed_by)} ${fmtAgo(t.completed_at)}.</p>` : ''}
    ${openBlockers.length && !t.completed_at ? html`<p class="banner warn">${icon('block', 14)} Waiting for ${openBlockers.length === 1 ? `“${openBlockers[0].title}”` : `${openBlockers.length} tasks`}.</p>` : ''}
    <p class="pane-flash" role="status" data-flash></p>
    <h2 class="sr" id="pane-title">${t.title}</h2>
    ${edit ? html`<label class="sr" for="d-title">Task name</label><textarea id="d-title" class="pane-title" rows="1" maxlength="300" data-field="title">${t.title}</textarea>`
      : html`<p class="pane-title ro">${t.title}</p>`}
    <div class="fields">
      ${field('Assignee', 'd-assignee', edit ? html`<div class="assignee">${avatar(t.assignee, { size: 'sm' })}
        <input id="d-assignee" class="input bare" type="email" data-people data-pick="assignee" placeholder="${t.assignee ? nameOf(t.assignee) : 'Assign to someone'}" value="" autocomplete="off" aria-describedby="d-assignee-now" />
        <span id="d-assignee-now" class="sr">${t.assignee ? `Assigned to ${nameOf(t.assignee)}` : 'No one'}</span>
        ${t.assignee !== state.me.email ? html`<button type="button" class="linkish" data-assign-me>Me</button>` : ''}${t.assignee ? html`<button type="button" class="icon-btn sm" data-unassign aria-label="Remove the assignee">${icon('x', 14)}</button>` : ''}</div>` : html`${avatar(t.assignee, { size: 'sm' })} ${t.assignee ? nameOf(t.assignee) : 'No one'}`)}
      ${field('Due date', 'd-due', edit ? html`<input id="d-due" class="input date${t.due_date && t.due_date < td && !t.completed_at ? ' overdue' : ''}" type="date" data-field="due_date" value="${t.due_date || ''}" />
        <span class="quick-dates">${t.due_date ? '' : html`<button type="button" class="linkish" data-due="0">Today</button><button type="button" class="linkish" data-due="1">Tomorrow</button>`}</span>` : dueChip(t, { empty: true }))}
      ${field('Start date', 'd-start', edit ? html`<input id="d-start" class="input date" type="date" data-field="start_date" value="${t.start_date || ''}" ${t.due_date ? raw(`max="${t.due_date}"`) : ''} />` : t.start_date || '—')}
      ${field('Status', 'd-status', edit ? html`<select id="d-status" class="input sel st-${t.status}" data-field="status">${STATUSES.map((s) => html`<option value="${s}" ${t.status === s ? raw('selected') : ''}>${STATUS_LABEL[s]}</option>`)}</select>` : STATUS_LABEL[t.status])}
      ${field('Priority', 'd-priority', edit ? html`<select id="d-priority" class="input sel" data-field="priority">${PRIORITIES.map((p) => html`<option value="${p}" ${t.priority === p ? raw('selected') : ''}>${PRIORITY_LABEL[p]}</option>`)}</select>` : PRIORITY_LABEL[t.priority])}
      ${!t.parent_id && ctxProject.sections.length > 1 ? field('Section', 'd-section', edit ? html`<select id="d-section" class="input sel" data-field="section_id">${ctxProject.sections.map((s) => html`<option value="${s.id}" ${t.section_id === s.id ? raw('selected') : ''}>${s.name}</option>`)}</select>` : '') : ''}
      ${field('Tags', 'd-tag', html`<div class="tags-edit">${t.tags.map((g) => html`<span class="tag">#${g}${edit ? html`<button type="button" class="tag-x" data-untag="${g}" aria-label="Remove tag ${g}">${icon('x', 12)}</button>` : ''}</span>`)}
        ${edit ? html`<form data-form="tag" class="inline-form"><label class="sr" for="d-tag">Add a tag</label><input id="d-tag" class="input bare" placeholder="Add tag" maxlength="40" autocomplete="off" /></form>` : t.tags.length ? '' : '—'}</div>`)}
      ${field('Effort', 'd-effort', edit ? html`<select id="d-effort" class="input sel" data-effort><option value="">Not sized</option>${EFFORT_SIZES.map((x) => html`<option value="${x.points}" ${t.effort === x.points ? raw('selected') : ''}>${effortLabel(x.points)}</option>`)}${t.effort != null && !EFFORT_SIZES.some((x) => x.points === t.effort) ? html`<option value="${t.effort}" selected>${effortLabel(t.effort)}</option>` : ''}</select>` : (t.effort != null ? effortLabel(t.effort) : 'Not sized'))}
      ${field('Go-live', 'd-live', edit ? html`<input id="d-live" class="input date" type="date" data-field="publish_date" value="${t.publish_date || ''}" />` : t.publish_date || '—')}
      ${field('Channel', 'd-channel', edit ? html`<select id="d-channel" class="input sel" data-field="channel"><option value="">None</option>${CHANNELS.map((c) => html`<option value="${c}" ${t.channel === c ? raw('selected') : ''}>${CHANNEL_LABEL[c]}</option>`)}</select>` : (t.channel ? CHANNEL_LABEL[t.channel] : '—'))}
      ${(d.fields || []).map((f) => field(f.name, `d-cf-${f.id}`, customEditor(f, (t.fields || {})[f.id], edit)))}
      ${field('Repeats', 'd-repeat', edit ? html`<select id="d-repeat" class="input sel" data-repeat>${['', ...FREQS].map((f) => html`<option value="${f}" ${(t.recurrence ? t.recurrence.freq : '') === f ? raw('selected') : ''}>${f ? describeRule({ freq: f, interval: 1 }) : 'Doesn’t repeat'}</option>`)}</select>` : (t.recurrence ? describeRule(t.recurrence) : 'Doesn’t repeat'))}
      ${field('Waits for', 'd-dep', html`<ul class="deps">${d.blocked_by.map((b) => html`<li class="${b.done ? 'done' : ''}">${icon(b.done ? 'check' : 'block', 14)}${b.id ? html`<button type="button" class="linkish" data-open-task="${b.id}">${b.title}</button>` : html`<span>${b.title}</span>`}${edit && b.id ? html`<button type="button" class="icon-btn sm" data-undep="${b.id}" aria-label="Stop waiting for ${b.title}">${icon('x', 14)}</button>` : ''}</li>`)}</ul>
        ${edit ? html`<label class="sr" for="d-dep">Add a task this one waits for</label><select id="d-dep" class="input sel sm" data-dep><option value="">${d.blocked_by.length ? 'Add another…' : 'Add a task it waits for…'}</option>
          ${projTasks.filter((x) => x.id !== t.id && !x.completed_at && !d.blocked_by.some((b) => b.id === x.id)).slice(0, 200).map((x) => html`<option value="${x.id}">${x.title}</option>`)}</select>` : d.blocked_by.length ? '' : '—'}
        ${d.blocking.length ? html`<p class="hint">Holding up: ${d.blocking.map((b, i) => html`${i ? ', ' : ''}${b.id ? html`<button type="button" class="linkish" data-open-task="${b.id}">${b.title}</button>` : b.title}`)}</p>` : ''}`)}
      ${field('Collaborators', 'd-follow', html`<div class="followers">${d.followers.map((f) => html`<span class="follower">${avatar(f.email, { size: 'sm' })}<span>${nameOf(f.email).split(' ')[0]}</span>${edit && f.email !== state.me.email ? html`<button type="button" class="icon-btn xs" data-unfollow="${f.email}" aria-label="Remove ${nameOf(f.email)}">${icon('x', 12)}</button>` : ''}</span>`)}
        ${edit ? html`<label class="sr" for="d-follow">Add a collaborator</label><input id="d-follow" class="input bare" type="email" data-people data-pick="follower" placeholder="Add someone" autocomplete="off" />` : ''}</div>
        <p class="hint">Collaborators get replies and changes in their Inbox.</p>`)}
    </div>

    ${genericLinks().length ? html`<section class="pane-sec" aria-labelledby="h-links"><div class="sec-head"><h3 id="h-links">Linked</h3><span class="count-pill">${genericLinks().length}</span></div>
      <ul class="links">${genericLinks().map((l) => html`<li><span class="lk-type">${LINK_LABEL[l.type] || l.type}</span><a href="${l.url}" target="_blank" rel="noopener noreferrer">${l.title}<span class="sr"> (opens in a new tab)</span>${icon('external', 13)}</a>
        ${l.status ? html`<span class="lk-status">${l.status}</span>` : ''}${edit ? html`<button type="button" class="icon-btn xs" data-unlink="${l.id}" aria-label="Remove the link to ${l.title}">${icon('x', 12)}</button>` : ''}</li>`)}</ul></section>` : ''}

    <section class="pane-sec" aria-labelledby="h-desc"><div class="sec-head"><h3 id="h-desc">Description</h3>${edit && !pane.dataset.editingDesc ? html`<button type="button" class="linkish" data-edit-desc>${t.description ? 'Edit' : 'Add'}</button>` : ''}</div>
      ${pane.dataset.editingDesc ? html`<form data-form="desc"><div class="rt-bar" role="toolbar" aria-label="Formatting">
          <button type="button" class="icon-btn sm" data-fmt="bold" aria-label="Bold">${icon('bold', 14)}</button>
          <button type="button" class="icon-btn sm" data-fmt="list" aria-label="Bulleted list">${icon('list', 14)}</button>
          <button type="button" class="icon-btn sm" data-fmt="num" aria-label="Numbered list">${icon('numbered', 14)}</button>
          <button type="button" class="icon-btn sm" data-fmt="link" aria-label="Link">${icon('link', 14)}</button></div>
        <label class="sr" for="d-desc">Description</label><textarea id="d-desc" class="input" rows="6" maxlength="20000">${t.description}</textarea>
        <p class="hint">**bold**, *italic*, “- ” for a list, and links.</p>
        <div class="row-end"><button type="button" class="btn sm" data-cancel-desc>Cancel</button><button class="btn sm primary">Save</button></div></form>`
      : t.description ? html`<div class="rich">${raw(renderRich(t.description, nameOf))}</div>` : html`<p class="muted small">${edit ? 'Add the details people need: the goal, links, who to ask.' : 'No description.'}</p>`}
    </section>

    ${t.parent_id ? '' : html`<section class="pane-sec" aria-labelledby="h-sub"><div class="sec-head"><h3 id="h-sub">Subtasks</h3>${d.subtasks.length ? html`<span class="count-pill">${d.subtasks.filter((s) => s.completed_at).length}/${d.subtasks.length}</span>` : ''}</div>
      <ul class="subs">${d.subtasks.map((s) => html`<li class="${s.completed_at ? 'done' : ''}">${completeBtn(s, { disabled: !edit })}<button type="button" class="linkish sub-title" data-open-task="${s.id}">${s.title}</button>${dueChip(s)}${s.assignee ? avatar(s.assignee, { size: 'sm' }) : ''}</li>`)}</ul>
      ${edit ? html`<form data-form="sub" class="inline-form add-line">${icon('plus', 16)}<label class="sr" for="d-sub">Add a subtask</label><input id="d-sub" class="input bare" placeholder="Add subtask" maxlength="300" autocomplete="off" /></form>` : ''}
    </section>`}

    <section class="pane-sec" aria-labelledby="h-check"><div class="sec-head"><h3 id="h-check">Checklist</h3>${d.checklist.length ? html`<span class="count-pill">${d.checklist.filter((c) => c.done).length}/${d.checklist.length}</span>` : ''}
      ${edit && state.me.features && state.me.features.ai && (t.description || '').trim().length >= 20 ? html`<button type="button" class="linkish small ai-btn" data-ai-checklist>${icon('sparkle', 14)}<span>Suggest steps from the brief</span></button>` : ''}</div>
      <ul class="checks">${d.checklist.map((c) => html`<li class="${c.done ? 'done' : ''}"><input type="checkbox" id="ck-${c.id}" data-check="${c.id}" ${c.done ? raw('checked') : ''} ${!edit ? raw('disabled') : ''} />
        <label for="ck-${c.id}">${c.text}</label>${edit ? html`<button type="button" class="icon-btn xs" data-uncheck-item="${c.id}" aria-label="Remove “${c.text}”">${icon('x', 12)}</button>` : ''}</li>`)}</ul>
      ${edit ? html`<form data-form="check" class="inline-form add-line">${icon('plus', 16)}<label class="sr" for="d-check">Add a checklist item</label><input id="d-check" class="input bare" placeholder="Add item" maxlength="300" autocomplete="off" /></form>` : ''}
    </section>

    <section class="pane-sec" aria-labelledby="h-files"><div class="sec-head"><h3 id="h-files">Files</h3>
      ${edit ? html`<label class="btn sm" for="d-file">${icon('paperclip', 14)}<span>Attach</span></label><input id="d-file" class="sr" type="file" multiple data-file />` : ''}</div>
      ${d.attachments.length ? html`<ul class="files">${d.attachments.map((a) => html`<li>${/^image\//.test(a.content_type) ? html`<a href="/files/${a.id}" target="_blank" rel="noopener" class="thumb" data-preview><img src="/files/${a.id}" alt="" loading="lazy" /></a>` : html`<span class="thumb file" data-preview>${icon('file', 20)}</span>`}
        <span class="file-meta"><a href="/files/${a.id}${/^image\/|pdf/.test(a.content_type) ? '' : '?download'}" target="_blank" rel="noopener">${a.name}</a><small>${fmtSize(a.size)} · ${nameOf(a.uploaded_by).split(' ')[0]} · ${fmtAgo(a.created_at)}</small></span>
        ${edit ? html`<button type="button" class="icon-btn xs" data-unfile="${a.id}" aria-label="Remove ${a.name}">${icon('x', 12)}</button>` : ''}</li>`)}</ul>` : html`<p class="muted small">${edit ? 'Drop files here, or Attach. Up to 25 MB each.' : 'No files.'}</p>`}
    </section>

    ${assetsSlot()}

    <section class="pane-sec feed" aria-labelledby="h-feed"><div class="sec-head"><h3 id="h-feed">Comments</h3>
      ${state.me.features && state.me.features.ai && d.comments.length >= 4 ? html`<button type="button" class="linkish small ai-btn" data-ai-thread>${icon('sparkle', 14)}<span>Summarise</span></button>` : ''}
      <label class="check small"><input type="checkbox" data-show-activity ${pane.dataset.activity ? raw('checked') : ''} /> Show history</label></div>
      <ol class="feed-list">${feedItems().map((it) => it.c ? commentItem(it.c) : html`<li class="act">${avatar(it.a.actor, { size: 'xs' })}<span><b>${nameOf(it.a.actor).split(' ')[0]}</b> ${ACTIVITY[it.a.action] ? ACTIVITY[it.a.action](it.a) : it.a.action} · <time datetime="${it.a.created_at}">${fmtAgo(it.a.created_at)}</time></span></li>`)}</ol>
      ${t.trashed_at ? '' : html`<form data-form="comment" class="composer"><label for="d-comment" class="sr">Write a comment</label>
        <div class="mention-wrap"><textarea id="d-comment" class="input" rows="2" maxlength="10000" placeholder="Comment, or @mention someone" aria-describedby="d-comment-hint"></textarea>
        <ul class="mention-list" role="listbox" id="mention-list" hidden></ul></div>
        <div class="row-end"><span class="hint" id="d-comment-hint">${navigator.platform && /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}+Enter to send</span><button class="btn sm primary">Comment</button></div></form>`}
    </section>
  </div>`);
  const ta = pane.querySelector('#d-title');
  if (ta) autoGrow(ta);
  mountTaskAssets(pane.querySelector('[data-int-assets]'), d, edit && !t.trashed_at, refresh); // js/integrations.js
  pane.querySelector('.pane-body').scrollTop = scroll;
  if (focusTitle) (ta || pane.querySelector('[data-close]')).focus();
  else if (active && pane.querySelector(`#${CSS.escape(active)}`)) pane.querySelector(`#${CSS.escape(active)}`).focus();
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

function field(label, id, content) {
  return html`<div class="frow"><span class="flabel" id="${id}-l">${label}</span><div class="fval" role="group" aria-labelledby="${id}-l">${content}</div></div>`;
}
function feedItems() {
  const items = d.comments.map((c) => ({ at: c.created_at, c }));
  if (pane.dataset.activity) for (const a of d.activity) items.push({ at: a.created_at, a });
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

// ---------------------------------------------------------------- saving

async function save(patch, { reload = false } = {}) {
  const t = d.task;
  const before = JSON.parse(JSON.stringify(t));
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
  if (el.dataset.showActivity !== undefined) { if (el.checked) pane.dataset.activity = '1'; else delete pane.dataset.activity; draw(); return; }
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
  if (el.dataset.pick === 'follower') act(() => api(`tasks/${d.task.id}/followers`, { method: 'POST', body: { add: [email], names: name ? [{ email, name }] : [] } }), `${name || email} will get updates.`);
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
      if (flash && who) flash.textContent = `${nameOf(who).split(' ')[0]} updated this just now${editing ? '. Save your change to see theirs.' : '.'}`;
      changed('task', nd.task);
    } catch { /* next time */ }
  }, 20000);
}
function stopPoll() { if (poll) clearInterval(poll); poll = null; }

// Keep the panel in step with changes made elsewhere (board drag, list edits).
onChange((what, t) => { if (what === 'task' && d && t && t.id === d.task.id && t.updated_at !== d.task.updated_at) { Object.assign(d.task, t); draw(); } });
