// Settings (alerts, quiet hours, digest, browser notifications, the desktop app), Help (how it works, shortcuts, the
// tour) and the cross-project task lists (saved filters, "due this week", search results).
import { $, api, changed, html, modKey, raw, render, state, toast, today } from './core.js';
import { installCard } from './pwa.js';
import { integrationsCard } from './integrations.js';
import { completeBtn, dueChip, priorityPill, projectDot, tagChips } from './taskui.js';

const KIND_LABEL = { comment: 'Replies on tasks I follow', due_soon: 'My tasks due soon', overdue: 'My overdue tasks', unblocked: 'My tasks that can start (what they waited for is done)', completed: 'Tasks I asked for are done' };
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h) => new Date(Date.UTC(2026, 0, 1, h)).toLocaleTimeString('en-US', { hour: 'numeric', timeZone: 'UTC' });
const ZONES = ['America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'Europe/London', 'Europe/Paris', 'Australia/Sydney', 'UTC'];

export function renderSettings(main) {
  const p = state.me.prefs;
  const tzs = [...new Set([p.tz, Intl.DateTimeFormat().resolvedOptions().timeZone, ...ZONES])];
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  render(main, html`<header class="page-head"><p class="eyebrow">Settings</p><h1 id="page-title" tabindex="-1">Settings</h1>
    <p class="lede">Everything lands in your Inbox. Choose what else reaches you, and when.</p></header>
  <form class="settings" data-prefs>
    <section class="card-sec" aria-labelledby="s-email"><h2 id="s-email">Email</h2>
      <label class="check"><input type="checkbox" name="email_action" ${p.email_action ? raw('checked') : ''} /> <span><b>Email me when something needs me</b><small>Assigned to you or @mentioned, and you haven’t seen it in the app within 10 minutes. Several at once come as one email.</small></span></label>
      <label class="check"><input type="checkbox" name="digest" ${p.digest ? raw('checked') : ''} /> <span><b>Daily digest</b><small>One short email with what’s due today and overdue. Nothing to say, no email.</small></span></label>
      <div class="field inline"><label for="s-dh">Digest at</label><select id="s-dh" class="input sel sm" name="digest_hour">${HOURS.map((h) => html`<option value="${h}" ${p.digest_hour === h ? raw('selected') : ''}>${hourLabel(h)}</option>`)}</select></div>
    </section>
    <section class="card-sec" aria-labelledby="s-quiet"><h2 id="s-quiet">Quiet hours</h2>
      <label class="check"><input type="checkbox" name="quiet" ${p.quiet ? raw('checked') : ''} /> <span><b>No email in quiet hours</b><small>It waits until they end. The Inbox still updates.</small></span></label>
      <div class="row-inline"><div class="field inline"><label for="s-qs">From</label><select id="s-qs" class="input sel sm" name="quiet_start">${HOURS.map((h) => html`<option value="${h}" ${p.quiet_start === h ? raw('selected') : ''}>${hourLabel(h)}</option>`)}</select></div>
      <div class="field inline"><label for="s-qe">to</label><select id="s-qe" class="input sel sm" name="quiet_end">${HOURS.map((h) => html`<option value="${h}" ${p.quiet_end === h ? raw('selected') : ''}>${hourLabel(h)}</option>`)}</select></div>
      <div class="field inline"><label for="s-tz">Time zone</label><select id="s-tz" class="input sel sm" name="tz">${tzs.map((z) => html`<option value="${z}" ${p.tz === z ? raw('selected') : ''}>${z.replace(/_/g, ' ')}</option>`)}</select></div></div>
    </section>
    <section class="card-sec" aria-labelledby="s-inbox"><h2 id="s-inbox">In my Inbox</h2>
      <p class="hint">Assigned to you and @mentions always show. Turn off the rest if you don’t need them.</p>
      ${Object.entries(KIND_LABEL).map(([k, l]) => html`<label class="check"><input type="checkbox" name="kind" value="${k}" ${p.off.includes(k) ? '' : raw('checked')} /> <span>${l}</span></label>`)}
    </section>
    <section class="card-sec" aria-labelledby="s-browser"><h2 id="s-browser">Browser notifications</h2>
      <label class="check"><input type="checkbox" name="browser" ${p.browser && perm === 'granted' ? raw('checked') : ''} ${perm === 'unsupported' || perm === 'denied' ? raw('disabled') : ''} /> <span><b>Show a notification when something needs me</b>
        <small>${perm === 'denied' ? 'Your browser blocks notifications for this site. Allow them in the browser’s site settings first.' : perm === 'unsupported' ? 'This browser can’t show notifications.' : 'Only while Yondr Tasks is open in the background (for example, as a desktop app).'}</small></span></label>
    </section>
  </form>
  <div data-integrations></div>
  <section class="card-sec" aria-labelledby="s-app"><h2 id="s-app">Desktop app</h2><div data-install></div></section>
  <section class="card-sec" aria-labelledby="s-tour"><h2 id="s-tour">Getting started</h2><p>See the five-step tour again.</p><button type="button" class="btn" data-tour>Take the tour</button></section>`);
  installCard($('[data-install]', main));
  integrationsCard($('[data-integrations]', main)); // owners and admins (js/integrations.js)
  $('[data-tour]', main).addEventListener('click', () => changed('tour'));
  const form = $('[data-prefs]', main);
  form.addEventListener('change', async (e) => {
    const fd = new FormData(form);
    const body = {
      email_action: fd.has('email_action'), digest: fd.has('digest'), quiet: fd.has('quiet'), browser: fd.has('browser'),
      digest_hour: Number(fd.get('digest_hour')), quiet_start: Number(fd.get('quiet_start')), quiet_end: Number(fd.get('quiet_end')), tz: fd.get('tz'),
      off: Object.keys(KIND_LABEL).filter((k) => !fd.getAll('kind').includes(k)),
    };
    if (e.target.name === 'browser' && e.target.checked && 'Notification' in window && Notification.permission !== 'granted') {
      const r = await Notification.requestPermission();
      if (r !== 'granted') { e.target.checked = false; body.browser = false; toast('The browser didn’t allow notifications.', { error: true }); }
    }
    try { const r = await api('prefs', { method: 'PUT', body }); state.me.prefs = r.prefs; toast('Saved.'); } catch (err) { toast(err.message, { error: true }); }
  });
}

export function renderHelp(main) {
  const keys = [['Q', 'New task, from anywhere'], [`${modKey} K`, 'Search, go anywhere, or create'], ['/', 'Filter the tasks on this page'], ['G then I', 'Inbox'], ['G then M', 'My Tasks'], ['?', 'This help'], ['Esc', 'Close the task or dialog'],
    ['Space', 'On a card: pick it up. Then arrow keys to move, Space to drop, Esc to cancel'], ['Enter', 'On a card: open it'], [`${modKey} Enter`, 'Send a comment']];
  render(main, html`<header class="page-head"><p class="eyebrow">Help</p><h1 id="page-title" tabindex="-1">How Yondr Tasks works</h1>
    <p class="lede">Simple by default. A few minutes here and you’ll know it all.</p></header>
  <div class="help">
    <section class="card-sec"><h2>The basics</h2><ol class="steps">
      <li><b>My Tasks</b> is your home: everything assigned to you, in every project, by day.</li>
      <li><b>Projects</b> hold the work for one thing: a campaign, an event, a newsletter. See a project as a <b>Board</b>, a <b>List</b>, a <b>Calendar</b> or a <b>Timeline</b>; it’s the same tasks each time.</li>
      <li><b>Drag</b> cards to move them: across columns on the board, to another day on the calendar, along the timeline. On a phone, press and hold first. With a keyboard: Space, arrows, Space.</li>
      <li><b>Open a task</b> to add details: dates, who’s on it, a checklist, files, and comments. Type <b>@</b> to mention someone.</li>
      <li>The <b>Inbox</b> tells you only what needs you. Email comes only when something needs you and you haven’t seen it here.</li></ol></section>
    <section class="card-sec"><h2>Quick add</h2><p>Press <kbd>Q</kbd> and type the task the way you’d say it. The date, priority and tags are picked out for you:</p>
      <ul class="examples"><li><code>Send the deck to Sam fri</code> → due this Friday</li><li><code>Book photographer next week #events</code> → next Monday, tagged events</li>
      <li><code>Approve banner tomorrow !high</code> → tomorrow, high priority</li><li><code>Report in 3 days</code>, <code>Dec 12</code>, <code>12/31</code>, <code>eom</code></li></ul></section>
    <section class="card-sec"><h2>Keyboard shortcuts</h2><table class="keys"><caption class="sr">Keyboard shortcuts</caption><tbody>${keys.map(([k, d]) => html`<tr><th scope="row"><kbd>${k}</kbd></th><td>${d}</td></tr>`)}</tbody></table></section>
    <section class="card-sec"><h2>Who sees what</h2><p>Workspace <b>members</b> see every project except private ones; <b>guests</b> see only the projects they’re added to. In a project, <b>viewers</b> can read and comment, <b>members</b> can change tasks, <b>admins</b> manage the project. Nothing is ever deleted for good: the trash keeps it, and you can restore it.</p></section>
    <section class="card-sec"><h2>Marketing Requests and the Asset Library</h2><p>An <b>approved marketing request</b> becomes a project here, with the brief (folded at the top of the project, read only), its files, the due date and the people. The requester sees its progress on their request. When every task is done, the person on it is reminded to deliver the work in Marketing Requests.</p>
      <p>On a task, <b>Link an asset</b> from the Asset Library (paste its link or pick one you can see). The task shows its version, review state and comments; <b>Review in Asset Library</b> opens the review. When the asset is approved there, the task moves to Done; if changes are requested, it moves back to Doing and the assignee hears about it. If you move the task yourself afterwards, it stays where you put it.</p></section>
    <section class="card-sec"><h2>Desktop app</h2><div data-install></div></section>
    <section class="card-sec"><h2>Still stuck?</h2><p>Use the <b>Feedback</b> tab on the right edge of the page: tell us what you expected, and we’ll fix it.</p>
      <button type="button" class="btn" data-tour>Take the tour</button></section>
  </div>`);
  installCard($('[data-install]', main));
  $('[data-tour]', main).addEventListener('click', () => changed('tour'));
}

/** Tasks across projects: /tasks?assignee=me&due=week, saved filters (/filters/:id) and search (/search?q=). */
export async function renderTaskQuery(main, { title, query, openTask, filterId = null }) {
  render(main, html`<header class="page-head"><p class="eyebrow">${filterId ? 'Saved filter' : 'All projects'}</p><h1 id="page-title" tabindex="-1">${title}</h1></header><div class="skel">${[1, 2, 3].map(() => html`<div class="skel-row"></div>`)}</div>`);
  const qs = new URLSearchParams({ ...query, today: today() });
  const r = await api(`tasks?${qs}`);
  const proj = new Map(r.projects.map((p) => [p.id, p]));
  render(main, html`<header class="page-head"><p class="eyebrow">${filterId ? 'Saved filter' : 'All projects'}</p><div class="ph-row"><h1 id="page-title" tabindex="-1">${title}</h1>
    <div class="ph-actions">${filterId ? html`<button type="button" class="btn danger sm" data-remove-filter>Remove filter</button>` : ''}</div></div>
    <p class="lede">${r.tasks.length} ${r.tasks.length === 1 ? 'task' : 'tasks'}</p></header>
  ${r.tasks.length ? html`<ul class="mt-list">${r.tasks.map((t) => { const p = proj.get(t.project_id); return html`<li class="mt-row${t.completed_at ? ' done' : ''}">${completeBtn(t, { disabled: true })}
    <button type="button" class="mt-title" data-open="${t.id}">${t.title}</button><span class="mt-meta">${tagChips(t.tags, 2)}${priorityPill(t.priority)}
    ${p ? html`<a class="proj-chip" href="/p/${p.id}" data-link>${projectDot(p.color)}<span>${p.is_personal ? 'My own' : p.name}</span></a>` : ''}${dueChip(t)}</span></li>`; })}</ul>`
    : html`<div class="empty"><h2>Nothing matches</h2><p>Try another filter, or clear it.</p></div>`}`);
  main.onclick = async (e) => {
    const o = e.target.closest('[data-open]');
    if (o) openTask(o.dataset.open);
    if (e.target.closest('[data-remove-filter]')) {
      await api(`filters/${filterId}/archive`, { method: 'POST' });
      state.filters = state.filters.filter((f) => f.id !== filterId);
      changed('filters');
      toast('Filter removed.');
      history.back();
    }
  };
}
