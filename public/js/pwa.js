// Install as a desktop app (Chrome, Edge), the service worker, the unread badge on the app icon, and browser
// notifications (only if the person turns them on in Settings, and only while the app is open).
import { changed, html, icon, local, render, state } from './core.js';

let installEvent = null;
export const canInstall = () => !!installEvent;
export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

export function setupPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Keep Chrome's own banner away; we offer it once, politely (Settings, Help, and one tip on My Tasks).
    e.preventDefault();
    installEvent = e;
    changed('install');
  });
  window.addEventListener('appinstalled', () => { installEvent = null; local.set('pwa.installed', true); changed('install'); });
  if ('serviceWorker' in navigator && location.protocol === 'https:' || location.hostname === 'localhost') {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
}

export async function install() {
  if (!installEvent) return false;
  installEvent.prompt();
  const { outcome } = await installEvent.userChoice;
  installEvent = null;
  changed('install');
  return outcome === 'accepted';
}

/** The install card (Settings and Help). */
export function installCard(el) {
  const draw = () => {
    if (!el.isConnected) return;
    const installed = isInstalled() || local.get('pwa.installed', false);
    render(el, html`<div class="install-card">
      <img src="/icons/icon-192.png" alt="" width="56" height="56" />
      <div><h3>Yondr Tasks on your desktop</h3>
      <p>${installed ? 'It’s installed. Open it from your dock, taskbar or Start menu, like any app.' : 'Install it as an app: its own window, a dock or taskbar icon with your unread count, and it opens in a second.'}</p>
      ${installed ? '' : installEvent ? html`<button type="button" class="btn primary" data-install>${icon('download')}<span>Install the app</span></button>`
        : html`<p class="hint">In Chrome or Edge on a computer: the install icon at the right of the address bar, or the ⋮ menu → <b>Cast, save and share → Install page as app</b>.</p>`}</div></div>`);
    const b = el.querySelector('[data-install]');
    if (b) b.addEventListener('click', async () => { await install(); draw(); });
  };
  draw();
  return draw;
}

/** The number on the app's icon (where the browser supports it). */
export function setBadge(n) {
  try {
    if (!('setAppBadge' in navigator)) return;
    if (n > 0) navigator.setAppBadge(n); else navigator.clearAppBadge();
  } catch { /* not supported */ }
}

/** Browser notifications for new action-needed Inbox items, while the app is open in the background. */
let lastNotified = local.get('notify.last', null);
export function notifyNew(items) {
  if (!state.me || !state.me.prefs.browser || !('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
  const fresh = items.filter((i) => !i.read && i.action_needed && (!lastNotified || i.updated_at > lastNotified));
  if (!fresh.length) return;
  lastNotified = fresh[0].updated_at;
  local.set('notify.last', lastNotified);
  const it = fresh[0];
  const n = new Notification(fresh.length === 1 ? it.task_title : `${fresh.length} tasks need you`, { body: fresh.length === 1 ? it.line : 'Open your Inbox.', icon: '/icons/icon-192.png', tag: 'yondr-tasks' });
  n.onclick = () => { window.focus(); location.href = fresh.length === 1 ? `/t/${it.task_id}` : '/inbox'; };
}
