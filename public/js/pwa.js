// Install as a desktop app (Chrome, Edge), the service worker, the unread badge on the app icon, and browser
// notifications (only if the person turns them on in Settings, and only while the app is open).
import { changed, html, icon, local, render, state, toast } from './core.js';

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
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
      // A new version took over this open page: its code is still the old one, so offer a reload rather than let the
      // two mix (a click that does nothing, a panel that won't open).
      const had = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (had) toast('Yondr Tasks has been updated.', { action: { label: 'Reload', run: () => location.reload() }, ms: 60000 });
      });
    }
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
      ${installed ? '' : installEvent ? html`<button type="button" class="btn primary" data-install-card>${icon('download')}<span>Install the app</span></button>`
        : html`<p class="hint">In Chrome or Edge on a computer: the install icon at the right of the address bar, or the ⋮ menu → <b>Cast, save and share → Install page as app</b>.</p>`}</div></div>`);
    const b = el.querySelector('[data-install-card]'); // not [data-install]: the sidebar's own handler (app.js) would prompt twice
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

// ---------------------------------------------------------------- desktop notifications with the app closed (Web Push)

const b64ToBytes = (s) => { const t = s.replace(/-/g, '+').replace(/_/g, '/'); const bin = atob(t + '==='.slice((t.length + 3) % 4)); return Uint8Array.from(bin, (c) => c.charCodeAt(0)); };
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** This browser's push subscription, or null. */
export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

/**
 * Turn desktop notifications on for this browser: ask the browser's permission (only now, after the person chose it),
 * subscribe with the app's public key, and tell the Worker. Returns true when it worked.
 */
export async function enablePush(api, key) {
  if (!pushSupported() || !key) return false;
  // Some browsers (no push service, e.g. a locked-down or headless one) never answer: give up after 15 seconds.
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('This browser couldn’t set up notifications. Try Chrome or Edge on a computer.')), 15000); });
  try { return await Promise.race([subscribePush(api, key), late]); } catch (e) {
    // Browser errors ("Registration failed - permission denied", AbortError…) in plain words; our API's own stay.
    if (e && e.status) throw e;
    throw new Error('This browser couldn’t set up notifications. Check that notifications are allowed for this site, or try Chrome or Edge on a computer.');
  } finally { clearTimeout(timer); }
}
async function subscribePush(api, key) {
  if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return false;
  const reg = (await navigator.serviceWorker.getRegistration('/')) || (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  const json = sub.toJSON();
  await api('push/subscribe', { method: 'POST', body: { endpoint: json.endpoint, keys: json.keys, label: navigator.userAgent.slice(0, 80) } });
  return true;
}

export async function disablePush(api) {
  const sub = await currentSubscription().catch(() => null);
  await api('push/unsubscribe', { method: 'POST', body: sub ? { endpoint: sub.endpoint } : {} });
  if (sub) await sub.unsubscribe().catch(() => {});
}
