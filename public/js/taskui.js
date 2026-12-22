// Small pieces every view shares, so a task looks the same everywhere (one truth): the complete button, due date,
// priority, tags, the little counts, and the board card.
import { avatar, html, icon, nameOf, PRIORITY_LABEL, raw, STATUS_LABEL, today } from './core.js';
import { dueLabel, daysBetween } from './dates.js';
import { describeRule } from './recur.js';
import { effortLabel } from './fields.js';

export function completeBtn(t, { disabled = false } = {}) {
  const done = !!t.completed_at;
  return html`<button type="button" class="done-btn${done ? ' is-done' : ''}" data-complete="${t.id}" aria-pressed="${done ? 'true' : 'false'}"
    aria-label="${done ? `Mark “${t.title}” not done` : `Mark “${t.title}” done`}" ${disabled ? raw('disabled') : ''}>${icon('check', 14)}</button>`;
}

/** "Today", "Fri", "Dec 12"; red when overdue, green-ish when today. */
export function dueChip(t, { empty = false } = {}) {
  if (!t.due_date) return empty ? html`<span class="due none">No date</span>` : '';
  const td = today();
  const diff = daysBetween(td, t.due_date);
  const cls = t.completed_at ? '' : diff < 0 ? ' overdue' : diff === 0 ? ' today' : diff <= 2 ? ' soon' : '';
  const label = dueLabel(t.due_date, td);
  return html`<span class="due${cls}" title="Due ${t.due_date}">${icon('calendar', 13)}<span>${diff < 0 && !t.completed_at ? `${label}` : label}</span>${t.recurrence ? html`<span class="sr">, repeats</span>${icon('repeat', 12)}` : ''}</span>`;
}

export function priorityPill(p) {
  if (!p || p === 'none') return '';
  return html`<span class="pri pri-${p}" title="Priority: ${PRIORITY_LABEL[p]}">${icon('flag', 12)}<span>${PRIORITY_LABEL[p]}</span></span>`;
}
export const statusPill = (s) => html`<span class="status st-${s}">${STATUS_LABEL[s] || s}</span>`;
export const tagChips = (tags, max = 3) => (tags || []).slice(0, max).map((t) => html`<span class="tag">#${t}</span>`).concat((tags || []).length > max ? [html`<span class="tag more">+${tags.length - max}</span>`] : []);

/** The little counts under a card: subtasks, checklist, comments, files, blocked, repeats. */
export function metaIcons(t) {
  const bits = [];
  if (t.blocked) bits.push(html`<span class="meta blocked" title="Waiting for another task">${icon('block', 13)}<span>Blocked</span></span>`);
  if (t.subtasks) bits.push(html`<span class="meta" title="Subtasks done">${icon('subtask', 13)}<span>${t.subtasks_done}/${t.subtasks}</span></span>`);
  if (t.checklist) bits.push(html`<span class="meta" title="Checklist">${icon('check-square', 13)}<span>${t.checklist_done}/${t.checklist}</span></span>`);
  if (t.comments) bits.push(html`<span class="meta" title="Comments">${icon('comment', 13)}<span>${t.comments}</span></span>`);
  if (t.attachments) bits.push(html`<span class="meta" title="Files">${icon('paperclip', 13)}<span>${t.attachments}</span></span>`);
  if (t.links) bits.push(html`<span class="meta" title="Linked items">${icon('link', 13)}<span>${t.links}</span></span>`);
  return bits;
}

/** A board card. `flash` = { by } shows "Updated by X just now" for a minute. */
export const effortPill = (t) => (t.effort == null ? '' : html`<span class="effort" title="Effort: ${effortLabel(t.effort)}">${effortLabel(t.effort).split(' · ')[0]}</span>`);

/** A board card. `mine`: on My board (always yours: no avatar). */
export function card(t, { canEdit = true, flash = null, select = null, mine = false } = {}) {
  return html`<article class="card-task${t.completed_at ? ' done' : ''}${flash ? ' flash' : ''}" data-drag="${t.id}" data-open="${t.id}" tabindex="0"
      aria-label="${t.title}${t.from_project ? `, in ${t.from_project.name}` : ''}${t.due_date ? `, due ${dueLabel(t.due_date, today())}` : ''}${t.assignee && !mine ? `, ${nameOf(t.assignee)}` : ''}"
      aria-roledescription="${canEdit ? 'Draggable task' : 'Task'}" aria-describedby="dnd-help">
    <div class="ct-top">${completeBtn(t, { disabled: !canEdit })}<h3 class="ct-title">${t.title}</h3>${select || ''}</div>
    ${t.tags.length || t.priority !== 'none' || t.effort != null ? html`<div class="ct-tags">${priorityPill(t.priority)}${effortPill(t)}${tagChips(t.tags, 2)}</div>` : ''}
    <div class="ct-foot">${dueChip(t)}<span class="ct-meta">${metaIcons(t)}</span>${t.assignee && !mine ? avatar(t.assignee, { size: 'sm' }) : ''}</div>
    ${t.from_project ? html`<a class="ct-proj" href="/p/${t.from_project.id}/${t.from_project.default_view || 'board'}" data-link data-jump title="Open the project “${t.from_project.name}”">${projectDot(t.from_project.color)}<span>${t.from_project.name}</span>${icon('chevron-right', 12)}</a>` : ''}
    ${flash ? html`<p class="ct-flash" role="status">${avatar(flash.by, { size: 'xs' })}<span>Updated by ${nameOf(flash.by).split(' ')[0]} just now</span></p>` : ''}
  </article>`;
}

export const repeatLabel = (rule) => (rule ? describeRule(rule) : 'Doesn’t repeat');
export const projectDot = (color) => html`<span class="pdot pc-${color || 'forest'}" aria-hidden="true"></span>`;
