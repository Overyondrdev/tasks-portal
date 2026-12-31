// Shared browser helpers for Yondr Tasks: the escaping html`` template, the API client, app state, toasts (with Undo),
// dialogs, people names and small formatting helpers. Plain ES modules, no framework.
import { todayIn } from './dates.js';

// ---------- escaping templates ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
function val(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(val).join('');
  if (v instanceof Raw) return v.s;
  return esc(v);
}
/** Tagged template: every interpolated value is escaped unless it is itself html`` / raw(). */
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? val(vals[i]) : ''); });
  return new Raw(out);
}
/** The one place markup is set (scripts/check.mjs refuses innerHTML elsewhere). */
export function render(el, content) {
  el.innerHTML = String(content);
  applyStyles(el);
  return el;
}
/** CSP-friendly dynamic styles: data-w / data-l / data-bg set through the CSSOM (no inline style attributes). */
export function applyStyles(root) {
  root.querySelectorAll('[data-w],[data-l],[data-bg],[data-col]').forEach((el) => {
    const d = el.dataset;
    if (d.w) el.style.width = d.w;
    if (d.l) el.style.left = d.l;
    if (d.bg) el.style.background = d.bg;
    if (d.col) el.style.gridColumn = d.col;
  });
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const icon = (name, size = 18) => raw(`<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`);

// ---------- state ----------
export const state = {
  me: null,           // GET /api/me
  wsId: null,         // current workspace
  ws: null,           // GET /api/workspaces/:id
  names: new Map(),   // email → name
  filters: [],        // saved filters
  unread: 0,
};
const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const changed = (what, data) => listeners.forEach((fn) => { try { fn(what, data); } catch (e) { console.error(e); } });

export const today = () => todayIn((state.me && state.me.prefs && state.me.prefs.tz) || Intl.DateTimeFormat().resolvedOptions().timeZone);

// ---------- people ----------
export function nameFromEmail(email) {
  return String(email || '').split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'Someone';
}
export const nameOf = (email) => (email ? state.names.get(email) || nameFromEmail(email) : '');
export const firstName = (email) => nameOf(email).split(' ')[0];
export function learnNames(obj) {
  if (!obj) return;
  for (const [e, n] of obj instanceof Map ? obj : Object.entries(obj)) if (e && n) state.names.set(e, n);
}
export const initials = (email) => (globalThis.YondrAvatar ? YondrAvatar.initials(nameOf(email), email) : nameOf(email).split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?');
const KIT_SIZE = { xs: 'xs', sm: 'sm', md: 'md', lg: 'lg' };
/**
 * A person's avatar: their Google photo, else first and last initials on a brand tint (the UI kit's yondr-avatar.js,
 * handbook 13 "UI kit"). Hidden from screen readers (the name is written next to it) unless `label` is given.
 */
export function avatar(email, { size = 'md', title = true, label = '' } = {}) {
  if (!email) return html`<span class="y-av y-av--${KIT_SIZE[size] || 'md'} av-empty" aria-hidden="true">${icon('user', size === 'xs' ? 11 : 13)}</span>`;
  const name = nameOf(email);
  const markup = globalThis.YondrAvatar ? YondrAvatar.html(email, { name, size: KIT_SIZE[size] || 'md', label })
    : `<span class="y-av y-av--${KIT_SIZE[size] || 'md'}" aria-hidden="true"><span class="y-av-ini">${esc(initials(email))}</span></span>`;
  return title ? raw(markup.replace('<span class="y-av', `<span title="${esc(name)}" class="y-av`)) : raw(markup);
}

// ---------- API ----------
export class ApiError extends Error { constructor(status, message, data) { super(message); this.status = status; this.data = data; } }
export async function api(path, { method = 'GET', body, raw: rawBody, headers = {}, signal } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && method !== 'HEAD') h['x-yondr-tasks'] = '1';
  if (body !== undefined) h['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api/${path}`, { method, headers: h, body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin', signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new ApiError(0, navigator.onLine === false ? 'You’re offline. Try again when you’re back online.' : 'Couldn’t reach Yondr Tasks. Try again.');
  }
  if (res.status === 401) {
    // Signed out (or the session expired): back to the Yondr sign-in, then here again.
    location.href = `https://auth.overyondrdev.com/login?return=${encodeURIComponent(location.href)}`;
    throw new ApiError(401, 'Please sign in again.');
  }
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) throw new ApiError(res.status, data.error || 'Something went wrong. Try again.', data);
  // A change that became a request (src/asks.js: someone else's task outside your line): say so everywhere (list,
  // calendar, timeline, board), and put the task back as it really is.
  if (method === 'PATCH' && /^tasks\/[\w-]+$/.test(path) && Array.isArray(data.asked) && data.asked.length && !headers['x-quiet-ask']) {
    for (const a of data.asked) toast(a.kind === 'task' ? `Asked ${nameOf(a.to)} for help. It’s theirs once they say yes.` : `Sent to ${nameOf(a.to)} as a request: the date changes if they agree.`);
    if (data.task) changed('task', data.task);
  }
  return data;
}

/**
 * Optimistic change: apply it now, send it, and undo it if the server says no.
 *   apply()    changes local state and re-renders (returns nothing)
 *   undo()     puts local state back and re-renders
 *   request()  the API call
 */
export async function optimistic({ apply, undo, request, error }) {
  apply();
  try { return await request(); } catch (e) {
    undo();
    toast(error || e.message, { error: true });
    throw e;
  }
}

// ---------- toasts ----------
let toastSeq = 0;
/** A short message at the bottom. { action: { label, run } } adds a button (e.g. Undo). Never takes focus. */
export function toast(message, { error = false, action = null, ms = 5000 } = {}) {
  const host = $('[data-toasts]');
  if (!host) return;
  const id = `toast-${++toastSeq}`;
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.id = id;
  render(el, html`<span>${message}</span>${action ? html`<button type="button" class="toast-btn">${action.label}</button>` : ''}<button type="button" class="toast-x" aria-label="Dismiss">${icon('x', 16)}</button>`);
  host.append(el);
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 200); };
  el.querySelector('.toast-x').addEventListener('click', close);
  if (action) el.querySelector('.toast-btn').addEventListener('click', () => { close(); action.run(); });
  setTimeout(close, error ? Math.max(ms, 7000) : ms);
  while (host.children.length > 3) host.firstElementChild.remove();
}

/** Screen reader announcements (drag and drop, saves). */
export function announce(text) {
  const el = $('[data-live]');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 30);
}

// ---------- dialogs ----------
/**
 * Open a modal dialog (native <dialog>: focus is trapped and returned; Escape closes).
 * Returns { el, close }. `onClose` runs once.
 */
export function dialog({ title, body, wide = false, onClose, label } = {}) {
  const d = document.createElement('dialog');
  d.className = `dlg${wide ? ' wide' : ''}`;
  d.setAttribute('aria-labelledby', 'dlg-title');
  render(d, html`<div class="dlg-head"><h2 id="dlg-title" tabindex="-1">${title}</h2>
    <button type="button" class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>
    <div class="dlg-body">${body}</div>`);
  if (label) { d.removeAttribute('aria-labelledby'); d.setAttribute('aria-label', label); }
  document.body.append(d);
  let closed = false;
  const close = () => { if (closed) return; closed = true; if (d.open) d.close(); d.remove(); if (onClose) onClose(); };
  d.addEventListener('close', close);
  d.addEventListener('click', (e) => { if (e.target === d) close(); });
  d.querySelector('[data-close]').addEventListener('click', close);
  d.showModal();
  const first = d.querySelector('[autofocus], input:not([type=hidden]), select, textarea');
  (first || d.querySelector('h2')).focus();
  return { el: d, close };
}

/** A yes/no question (three words or fewer on the button). */
export function confirmDialog({ title, text, yes = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const { el, close } = dialog({ title, body: html`<p>${text}</p><div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button>
      <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-yes>${yes}</button></div>`, onClose: () => resolve(answer) });
    el.querySelector('[data-no]').addEventListener('click', close);
    el.querySelector('[data-yes]').addEventListener('click', () => { answer = true; close(); });
    el.querySelector('[data-yes]').focus();
  });
}

// ---------- formatting ----------
export function fmtAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const PRIORITY_LABEL = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
export const STATUS_LABEL = { todo: 'To do', doing: 'Doing', review: 'Review', done: 'Done' };
export const STATUSES = ['todo', 'doing', 'review', 'done'];
export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
export const COLORS = { forest: '#1C300B', moss: '#4F6B35', lichen: '#B5D63A', sky: '#2F6F9F', plum: '#7A3E6E', clay: '#A3542B', sun: '#B98A00', stone: '#7B7F70' };

// ---------- keyboard ----------
/** Is the person typing in a field (so single-key shortcuts must not fire)? */
export function typing(e) {
  const t = e.target;
  return !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
}
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl';

// ---------- storage (per-person conveniences only; never data) ----------
export const local = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

/** Ask for one line of text (e.g. a new name). Resolves to the text, or null if cancelled. */
export function askText({ title, label, value = '', yes = 'Save', max = 120 }) {
  return new Promise((resolve) => {
    let answer = null;
    const { el, close } = dialog({ title, body: html`<form><div class="field"><label for="ask-in">${label}</label>
      <input id="ask-in" class="input" value="${value}" maxlength="${max}" required /></div>
      <div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">${yes}</button></div></form>`, onClose: () => resolve(answer) });
    el.querySelector('[data-no]').addEventListener('click', close);
    el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); answer = el.querySelector('#ask-in').value.trim() || null; close(); });
    el.querySelector('#ask-in').select();
  });
}
