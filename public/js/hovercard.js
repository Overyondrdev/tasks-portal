// A task's summary on hover (owner, 19 Dec 2026): point at a task on a calendar and a small card shows what it is,
// whose it is, when it's due and how far along it is; click opens the task panel on the right to read and edit it.
// Keyboard focus shows the same card (and screen readers get it as the chip's description). Not on touch screens:
// a tap opens the panel. The card never takes the pointer, so it can't get in the way of a click or a drag.
import { avatar, html, nameOf, PRIORITY_LABEL, render, STATUS_LABEL, today } from './core.js';
import { dueLabel } from './dates.js';
import { plainText } from './text.js';
import { metaIcons } from './taskui.js';

let card = null;
let timer = 0;
let current = null;

const fine = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function hide() {
  clearTimeout(timer);
  if (current) current.removeAttribute('aria-describedby');
  current = null;
  if (card) card.hidden = true;
}

function place(chip) {
  const r = chip.getBoundingClientRect();
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const gap = 8;
  let top = r.bottom + gap;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - gap - h);
  const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
  card.style.top = `${Math.round(top)}px`;
  card.style.left = `${Math.round(left)}px`;
}

function show(chip, info) {
  if (!card) {
    card = document.createElement('div');
    card.className = 'hovercard';
    card.id = 'hovercard';
    card.setAttribute('role', 'tooltip');
    card.hidden = true;
    document.body.append(card);
  }
  const { task: t, project, live } = info;
  const td = today();
  const overdue = t.due_date && !t.completed_at && t.due_date < td;
  const desc = plainText(t.description || '', nameOf).replace(/\s+/g, ' ').trim();
  render(card, html`
    <p class="hc-title">${t.title}</p>
    ${project ? html`<p class="hc-where"><span class="pdot pc-${project.color || 'forest'}" aria-hidden="true"></span><span>${project.name}</span>${info.channel ? html`<span> · ${info.channel}</span>` : ''}</p>` : ''}
    <dl class="hc-facts">
      ${t.due_date ? html`<dt>Due</dt><dd class="${overdue ? 'late' : ''}">${dueLabel(t.due_date, td)}</dd>` : ''}
      ${live ? html`<dt>Goes live</dt><dd>${dueLabel(live, td)}</dd>` : ''}
      <dt>Who</dt><dd class="hc-who">${t.assignee ? html`${avatar(t.assignee, { size: 'xs', title: false })}<span>${nameOf(t.assignee)}</span>` : 'Unassigned'}</dd>
      <dt>Status</dt><dd>${t.completed_at ? 'Done' : STATUS_LABEL[t.status] || 'To do'}${t.priority && t.priority !== 'none' ? ` · ${PRIORITY_LABEL[t.priority]} priority` : ''}</dd>
    </dl>
    ${desc ? html`<p class="hc-desc">${desc.length > 160 ? `${desc.slice(0, 157)}…` : desc}</p>` : ''}
    ${metaIcons(t).length ? html`<p class="hc-meta">${metaIcons(t)}</p>` : ''}
    <p class="hc-hint">Click to open</p>`);
  card.classList.toggle('still', reduced());
  card.hidden = false;
  place(chip);
  current = chip;
  chip.setAttribute('aria-describedby', 'hovercard');
}

/**
 * Show summaries for the `[data-open]` chips inside `el`. `lookup(id)` returns { task, project, live?, channel? }
 * or null (then nothing shows).
 */
export function attachHoverCards(el, lookup) {
  if (el.dataset.hovercards) return;
  el.dataset.hovercards = '1';
  const target = (e) => e.target.closest && e.target.closest('[data-open]');
  el.addEventListener('mouseover', (e) => {
    const chip = target(e);
    if (!chip || !fine() || chip === current) return;
    if (document.documentElement.classList.contains('dragging')) return;
    clearTimeout(timer);
    timer = setTimeout(() => { const info = lookup(chip.dataset.open, chip); if (info && document.contains(chip)) show(chip, info); }, 350);
  });
  el.addEventListener('mouseout', (e) => {
    const chip = target(e);
    if (chip && !chip.contains(e.relatedTarget)) hide();
  });
  el.addEventListener('focusin', (e) => {
    const chip = target(e);
    if (!chip || chip !== e.target) return;
    const info = lookup(chip.dataset.open, chip);
    if (info) show(chip, info);
  });
  el.addEventListener('focusout', hide);
  el.addEventListener('pointerdown', hide);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && current) { e.stopPropagation(); hide(); } else if (e.key === ' ' || e.key === 'Enter') hide(); });
}

// Anything that moves the page or opens something else puts the card away.
window.addEventListener('scroll', hide, true);
window.addEventListener('resize', hide);
window.addEventListener('popstate', hide);
