// Your profile (the picture at the foot of the sidebar; /settings still opens it): who you are, Email settings in place
// (#email: every email links there), then alerts, quiet hours, browser notifications and the desktop app. Help (how it works, shortcuts, the
// tour) and the cross-project task lists (saved filters, "due this week", search results).
import { $, api, avatar, changed, html, icon, modKey, raw, render, state, toast, today } from './core.js';
import { disablePush, enablePush, installCard, pushSupported } from './pwa.js';
import { integrationsCard } from './integrations.js';
import { completeBtn, dueChip, priorityPill, projectDot, tagChips } from './taskui.js';

const KIND_LABEL = { comment: 'Replies on tasks I follow', due_soon: 'My tasks due soon', overdue: 'My overdue tasks', unblocked: 'My tasks that can start (what they waited for is done)', completed: 'Tasks I asked for are done', status_due: 'Reminders to post my projects’ status updates', request_delivered: 'A marketing request was delivered while my project still has open tasks' };
const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const SUMMARY_HOURS = Array.from({ length: 11 }, (_, i) => 8 + i); // 8 am – 6 pm Eastern (src/prefs.js)
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Email settings (handbook 06 "Email settings: each person chooses"): each kind, its choices and one line on each.
const ASK_CHOICES = [
  ['now', 'Email right away', 'When someone asks you to review a task or changes are requested on yours. Can’t be turned off: work would stall.'],
  ['twice', 'Email twice a day', 'Your asks together at 9 am and 2 pm Eastern on working days. Can’t be turned off: work would stall.']];
const MENTION_CHOICES = [
  ['now', 'Email right away', 'When someone @mentions you and you haven’t seen it here after 10 minutes. Three or more come as one.'],
  ['hourly', 'Hourly roundup', 'At most one email an hour with the mentions you haven’t seen.'],
  ['daily', 'Daily roundup', 'One email a day with the mentions you haven’t seen.'],
  ['weekly', 'Weekly roundup', 'One email a week with the mentions you haven’t seen.'],
  ['off', 'Off (Inbox only)', 'No emails for mentions. They’re in your Inbox.']];
const OTHER_CHOICES = [
  ['off', 'Off (Inbox only)', 'Assignments, replies, due dates and the rest stay in your Inbox.'],
  ['daily', 'Daily roundup', 'One email a day: what’s new in your Inbox, due today and overdue.'],
  ['weekly', 'Weekly roundup', 'One email a week: what’s new in your Inbox, due today and overdue.']];
const choiceLine = (list, v) => (list.find((c) => c[0] === v) || list[0])[2];
const emailRow = (name, label, value, list) => html`<div class="email-row field">
  <label for="s-${name}">${label}</label>
  <select id="s-${name}" class="input sel sm" name="${name}" aria-describedby="s-${name}-why">${list.map(([v, l]) => html`<option value="${v}" ${value === v ? raw('selected') : ''}>${l}</option>`)}</select>
  <small class="hint" id="s-${name}-why" data-why="${name}">${choiceLine(list, value)}</small></div>`;
/** Show the roundup time fields only for the roundups picked; update each row's one-line explanation. */
function syncEmail(form) {
  const v = (n) => form.querySelector(`[name=${n}]`).value;
  const modes = [v('mention_mode'), v('other_mode')];
  form.querySelector('[data-when-hour]').hidden = !modes.some((m) => m === 'daily' || m === 'weekly');
  form.querySelector('[data-when-day]').hidden = !modes.includes('weekly');
  form.querySelector('[data-when-workdays]').hidden = !modes.includes('daily');
  form.querySelector('[data-when]').hidden = [...form.querySelectorAll('[data-when] > *')].every((el) => el.hidden);
  for (const [n, list] of [['ask_mode', ASK_CHOICES], ['mention_mode', MENTION_CHOICES], ['other_mode', OTHER_CHOICES]]) form.querySelector(`[data-why=${n}]`).textContent = choiceLine(list, v(n));
}
const hourLabel = (h) => new Date(Date.UTC(2026, 0, 1, h)).toLocaleTimeString('en-US', { hour: 'numeric', timeZone: 'UTC' });
const ZONES = ['America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'Europe/London', 'Europe/Paris', 'Australia/Sydney', 'UTC'];

export function renderSettings(main) {
  const p = state.me.prefs;
  const tzs = [...new Set([p.tz, Intl.DateTimeFormat().resolvedOptions().timeZone, ...ZONES])];
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const feats = state.me.features || {};
  const canPush = feats.push && pushSupported();
  const ws = state.me.workspaces.find((w) => w.id === state.wsId);
  const role = ws && ROLE_LABEL[ws.role] ? ROLE_LABEL[ws.role] : state.me.app_role === 'owner' ? 'Owner' : '';
  render(main, html`<header class="page-head"><div class="ph-row"><div class="ph-title profile-head">${avatar(state.me.email, { size: 'lg' })}<div><p class="eyebrow">Your account</p><h1 id="page-title" tabindex="-1">Your profile</h1>
    <p class="lede profile-who"><b>${state.me.name || state.me.email}</b><span>${state.me.email}</span>${role ? html`<span>${role}</span>` : ''}</p></div></div>
    <div class="ph-actions"><a class="btn" href="https://auth.overyondrdev.com/logout?return=${encodeURIComponent(location.origin)}">Sign out</a></div></div></header>
  <form class="settings" data-prefs>
    <section class="card-sec" id="email" aria-labelledby="s-email"><h2 id="s-email">Email settings</h2>
      <p class="hint">Choose how and how often Yondr Tasks emails you. Everything is always in your Inbox.</p>
      ${emailRow('ask_mode', 'Asked to act', p.ask_mode, ASK_CHOICES)}
      ${emailRow('mention_mode', 'Mentioned', p.mention_mode, MENTION_CHOICES)}
      ${emailRow('other_mode', 'Everything else', p.other_mode, OTHER_CHOICES)}
      <div class="email-when" data-when>
        <div class="field inline" data-when-hour><label for="s-rh">Roundups at (Eastern)</label><select id="s-rh" class="input sel sm" name="roundup_hour">${SUMMARY_HOURS.map((h) => html`<option value="${h}" ${p.roundup_hour === h ? raw('selected') : ''}>${hourLabel(h)}</option>`)}</select></div>
        <div class="field inline" data-when-day><label for="s-rd">Weekly on</label><select id="s-rd" class="input sel sm" name="roundup_day">${WEEKDAYS.map((d, i) => html`<option value="${i}" ${p.roundup_day === i ? raw('selected') : ''}>${d}</option>`)}</select></div>
        <label class="check" data-when-workdays><input type="checkbox" name="roundup_workdays" ${p.roundup_workdays !== false ? raw('checked') : ''} /> <span>Daily roundups only on working days</span></label>
      </div>
      <p class="hint">A roundup is one email with everything since the last one. Nothing new, no email.</p>
    </section>
    <section class="card-sec" aria-labelledby="s-board"><h2 id="s-board">My board</h2>
      <label class="check"><input type="checkbox" name="board_in_my_tasks" ${p.board_in_my_tasks !== false ? raw('checked') : ''} /> <span><b>List my board’s tasks in My Tasks</b><small>Tagged “My board”, in the right Today or Upcoming group, so My Tasks stays your one daily list. Only you see them.</small></span></label>
    </section>
    <section class="card-sec" aria-labelledby="s-quiet"><h2 id="s-quiet">Quiet hours</h2>
      <label class="check"><input type="checkbox" name="quiet" ${p.quiet ? raw('checked') : ''} /> <span><b>No mention emails in quiet hours</b><small>They wait until quiet hours end. Asks to act still come. The Inbox still updates.</small></span></label>
      <div class="row-inline"><div class="field inline"><label for="s-qs">From</label><select id="s-qs" class="input sel sm" name="quiet_start">${HOURS.map((h) => html`<option value="${h}" ${p.quiet_start === h ? raw('selected') : ''}>${hourLabel(h)}</option>`)}</select></div>
      <div class="field inline"><label for="s-qe">to</label><select id="s-qe" class="input sel sm" name="quiet_end">${HOURS.map((h) => html`<option value="${h}" ${p.quiet_end === h ? raw('selected') : ''}>${hourLabel(h)}</option>`)}</select></div>
      <div class="field inline"><label for="s-tz">Time zone</label><select id="s-tz" class="input sel sm" name="tz">${tzs.map((z) => html`<option value="${z}" ${p.tz === z ? raw('selected') : ''}>${z.replace(/_/g, ' ')}</option>`)}</select></div></div>
    </section>
    <section class="card-sec" aria-labelledby="s-inbox"><h2 id="s-inbox">In my Inbox</h2>
      <p class="hint">Assigned to you and @mentions always show. Turn off the rest if you don’t need them.</p>
      ${Object.entries(KIND_LABEL).map(([k, l]) => html`<label class="check"><input type="checkbox" name="kind" value="${k}" ${p.off.includes(k) ? '' : raw('checked')} /> <span>${l}</span></label>`)}
    </section>
    <section class="card-sec" aria-labelledby="s-browser"><h2 id="s-browser">Desktop notifications</h2>
      ${canPush ? html`<label class="check"><input type="checkbox" name="push" data-push ${p.push && perm === 'granted' ? raw('checked') : ''} ${perm === 'denied' ? raw('disabled') : ''} /> <span><b>Notify me on this computer, even when Tasks is closed</b>
        <small>Only when something needs you (assigned to you, @mentioned) and you haven’t seen it in the app. Several at once come as one. Never in your quiet hours.</small></span></label>
        ${p.push && perm === 'granted' ? html`<p class="row-inline"><button type="button" class="btn sm" data-push-test>Send a test notification</button></p>` : ''}` : ''}
      <label class="check"><input type="checkbox" name="browser" ${p.browser && perm === 'granted' ? raw('checked') : ''} ${perm === 'unsupported' || perm === 'denied' ? raw('disabled') : ''} /> <span><b>${canPush ? 'Also while Tasks is open in the background' : 'Show a notification when something needs me'}</b>
        <small>${perm === 'denied' ? 'Your browser blocks notifications for this site. Allow them in the browser’s site settings first.' : perm === 'unsupported' ? 'This browser can’t show notifications.' : 'Only while Yondr Tasks is open in the background (for example, as a desktop app).'}</small></span></label>
    </section>
    ${feats.slack ? html`<section class="card-sec" aria-labelledby="s-slack"><h2 id="s-slack">Slack</h2>
      <label class="check"><input type="checkbox" name="slack_dm" ${p.slack_dm ? raw('checked') : ''} /> <span><b>Send “needs you” alerts to me in Slack instead of email</b><small>The same alerts, at the same times, as a direct message from Yondr Tasks.</small></span></label>
      <p class="hint">In Slack: <code>/task Send the deck fri</code> adds a task for you, and “Create task from message” is in every message’s ⋯ menu.</p></section>` : ''}
  </form>
  <div data-integrations></div>
  ${feats.ical ? html`<section class="card-sec" aria-labelledby="s-cal"><h2 id="s-cal">Your calendar</h2><div data-feed></div></section>` : ''}
  ${state.me.app_role === 'owner' ? html`<section class="card-sec" aria-labelledby="s-owner"><h2 id="s-owner">For app owners</h2><div data-owner></div></section>` : ''}
  <section class="card-sec" aria-labelledby="s-app"><h2 id="s-app">Desktop app</h2><div data-install-slot></div></section>
  <section class="card-sec" aria-labelledby="s-tour"><h2 id="s-tour">Getting started</h2><p>See the short tour again.</p><button type="button" class="btn" data-tour>Take the tour</button></section>`);
  installCard($('[data-install-slot]', main));
  if (location.hash === '#email') { const sec = $('#email', main); if (sec) sec.scrollIntoView({ block: 'start' }); } // emails link here
  integrationsCard($('[data-integrations]', main)); // owners and admins (js/integrations.js)
  $('[data-tour]', main).addEventListener('click', () => changed('tour'));
  const feed = $('[data-feed]', main);
  if (feed) feedCard(feed);
  const own = $('[data-owner]', main);
  if (own) ownerCard(own);
  const test = $('[data-push-test]', main);
  if (test) test.addEventListener('click', async () => { try { const r = await api('push/test', { method: 'POST' }); toast(r.sent ? 'Sent. It should appear in a moment.' : 'Nothing was sent: turn notifications off and on again.', { error: !r.sent }); } catch (err) { toast(err.message, { error: true }); } });
  const form = $('[data-prefs]', main);
  syncEmail(form);
  form.addEventListener('change', async (e) => {
    syncEmail(form);
    const fd = new FormData(form);
    if (e.target.name === 'push') {
      try {
        if (e.target.checked) {
          const { key } = await api('push');
          if (!(await enablePush(api, key))) { e.target.checked = false; toast('The browser didn’t allow notifications.', { error: true }); return; }
        } else await disablePush(api);
        const r = await api('prefs', { method: 'PUT', body: { push: e.target.checked } });
        state.me.prefs = r.prefs;
        toast(e.target.checked ? 'Desktop notifications are on for this computer.' : 'Desktop notifications are off.');
        renderSettings(main);
      } catch (err) { e.target.checked = false; toast(err.message || 'Couldn’t turn on notifications.', { error: true }); }
      return;
    }
    const body = {
      board_in_my_tasks: fd.has('board_in_my_tasks'),
      ask_mode: fd.get('ask_mode'), mention_mode: fd.get('mention_mode'), other_mode: fd.get('other_mode'),
      roundup_hour: Number(fd.get('roundup_hour')), roundup_day: Number(fd.get('roundup_day')), roundup_workdays: fd.has('roundup_workdays'),
      quiet: fd.has('quiet'), browser: fd.has('browser'),
      ...(form.querySelector('[name=slack_dm]') ? { slack_dm: fd.has('slack_dm') } : {}),
      quiet_start: Number(fd.get('quiet_start')), quiet_end: Number(fd.get('quiet_end')), tz: fd.get('tz'),
      off: Object.keys(KIND_LABEL).filter((k) => !fd.getAll('kind').includes(k)),
    };
    if (e.target.name === 'browser' && e.target.checked && 'Notification' in window && Notification.permission !== 'granted') {
      const r = await Notification.requestPermission();
      if (r !== 'granted') { e.target.checked = false; body.browser = false; toast('The browser didn’t allow notifications.', { error: true }); }
    }
    try { const r = await api('prefs', { method: 'PUT', body }); state.me.prefs = r.prefs; toast('Saved.'); } catch (err) { toast(err.message, { error: true }); }
  });
}

/** The private calendar link: made here, shown once, revocable. */
async function feedCard(el) {
  const draw = (st, url = null) => render(el, html`<p>See your tasks with a due date or a go-live date in Google Calendar, Outlook or Apple Calendar. The link is private to you: anyone with it can see those task names, so don’t share it.</p>
    ${url ? html`<div class="field"><label for="feed-url">Your private link (shown once)</label><input id="feed-url" class="input" readonly value="${url}" /></div>
      <p class="row-inline"><button type="button" class="btn sm primary" data-copy-feed>Copy link</button></p>
      <p class="hint">Google Calendar: Other calendars → <b>+</b> → <b>From URL</b> → paste. It refreshes every few hours.</p>`
    : html`<p class="hint">${st.active ? `You have a link (made ${st.created_at.slice(0, 10)}${st.last_used_at ? `, last read ${st.last_used_at.slice(0, 10)}` : ''}). Lost it? Make a new one; the old one stops working.` : 'No link yet.'}</p>`}
    <p class="row-inline"><button type="button" class="btn sm" data-new-feed>${st.active ? 'Make a new link' : 'Make my calendar link'}</button>${st.active ? html`<button type="button" class="btn sm danger" data-stop-feed>Turn it off</button>` : ''}</p>`);
  let st = await api('calendar-feed');
  draw(st);
  el.addEventListener('click', async (e) => {
    try {
      if (e.target.closest('[data-new-feed]')) { const r = await api('calendar-feed', { method: 'POST' }); st = await api('calendar-feed'); draw(st, r.url); $('#feed-url', el).select(); }
      if (e.target.closest('[data-stop-feed]')) { await api('calendar-feed/revoke', { method: 'POST' }); st = await api('calendar-feed'); draw(st); toast('Your calendar link is off.'); }
      if (e.target.closest('[data-copy-feed]')) { await navigator.clipboard.writeText($('#feed-url', el).value); toast('Link copied.'); }
    } catch (err) { toast(err.message, { error: true }); }
  });
}

/** App owners: AI help, calendar links and Slack on or off (Slack and email also need their secrets). */
async function ownerCard(el) {
  const draw = (r) => {
    const s = r.settings;
    render(el, html`<form data-own>
      <label class="check"><input type="checkbox" name="ai_enabled" ${s.ai_enabled ? raw('checked') : ''} ${r.ready.ai ? '' : raw('disabled')} /> <span><b>AI help</b><small>${r.ready.ai ? 'Suggested steps from a brief, thread summaries, “What changed while I was away?”. Always a draft people accept; answers are cached.' : 'Not available on this deployment (no Workers AI binding).'}</small></span></label>
      <div class="field inline"><label for="o-limit">AI requests per person per day</label><input id="o-limit" class="input sm" type="number" min="0" max="500" name="ai_daily_limit" value="${s.ai_daily_limit}" /></div>
      <label class="check"><input type="checkbox" name="ical_enabled" ${s.ical_enabled ? raw('checked') : ''} /> <span><b>Calendar links</b><small>Lets each person make a private iCal link of their tasks (Your profile → Your calendar).</small></span></label>
      <label class="check"><input type="checkbox" name="slack_enabled" ${s.slack_enabled ? raw('checked') : ''} ${r.ready.slack ? '' : raw('disabled')} /> <span><b>Slack</b><small>${r.ready.slack ? '/task, “Create task from message”, and alerts as Slack DMs for people who choose them.' : 'Waiting for the Slack app’s secrets (docs/INTEGRATIONS.md in the repository).'}</small></span></label>
      <p class="hint">Desktop notifications: ${r.ready.push ? 'ready' : 'waiting for the VAPID keys'}. Email: ${r.ready.email ? 'on' : 'off (no Resend key yet)'}.</p></form>`);
  };
  draw(await api('app-settings'));
  el.addEventListener('change', async (e) => {
    const f = el.querySelector('[data-own]');
    const fd = new FormData(f);
    const body = { ai_enabled: fd.has('ai_enabled'), ical_enabled: fd.has('ical_enabled'), slack_enabled: fd.has('slack_enabled'), ai_daily_limit: Number(fd.get('ai_daily_limit')) };
    try { const r = await api('app-settings', { method: 'PUT', body }); draw(r); state.me = await api('me'); toast('Saved.'); } catch (err) { toast(err.message, { error: true }); }
    void e;
  });
}

export function renderHelp(main) {
  const keys = [['Q', 'New task, from anywhere'], [`${modKey} K`, 'Search, go anywhere, or create'], ['/', 'Filter the tasks on this page'], ['G then I', 'Inbox'], ['G then M', 'My Tasks'], ['?', 'This help'], ['Esc', 'Close the task or dialog'],
    ['G then B', 'My board'], ['Space', 'On a card: pick it up. Then arrow keys to move, Space to drop, Esc to cancel'], ['Enter', 'On a card: open it'], [`${modKey} Enter`, 'Send a comment'],
    ['Shift click', 'In List or Board: select a range of tasks'], [`${modKey} click`, 'On a card: add it to the selection'], ['Esc', 'With tasks selected: clear the selection']];
  render(main, html`<header class="page-head"><p class="eyebrow">Help</p><h1 id="page-title" tabindex="-1">How Yondr Tasks works</h1>
    <p class="lede">Simple by default. A few minutes here and you’ll know it all.</p></header>
  <div class="help">
    <section class="card-sec"><h2>The basics</h2><ol class="steps">
      <li><b>My Tasks</b> is your home: everything assigned to you, in every project, by day.</li>
      <li><b>My board</b> is your own board, apart from any project: only you can see it. See below.</li>
      <li><b>Projects</b> hold the work for one thing: a campaign, an event, a newsletter. See a project as a <b>Board</b>, a <b>List</b>, a <b>Calendar</b> or a <b>Timeline</b>; it’s the same tasks each time.</li>
      <li><b>Drag</b> cards to move them: across columns on the board, to another day on the calendar, along the timeline. On a phone, press and hold first. With a keyboard: Space, arrows, Space.</li>
      <li><b>Open a task</b> to add details: dates, who’s on it, a checklist, files, and comments. Type <b>@</b> to mention someone.</li>
      <li>The <b>Inbox</b> tells you only what needs you. Email comes when you’re asked to act (review a task, changes requested) or @mentioned and haven’t seen it here. On your profile (your picture at the foot of the sidebar) → Email settings, choose right away, a roundup or off for each.</li></ol></section>
    <section class="card-sec" id="my-board"><h2>My board</h2><ul class="steps">
      <li><b>Only you can see it</b>: not your manager, not workspace admins, not app owners. It isn’t a project and isn’t listed with them.</li>
      <li>Three columns to start, <b>To do</b>, <b>Doing</b> and <b>Done</b>. Rename them, add your own, or move them left and right from each column’s ⋯ menu.</li>
      <li><b>Drag</b> cards between columns (on a phone, press and hold; with a keyboard, Space, arrows, Space). A card dragged to <b>Done</b> is done, and a task you tick off anywhere moves to Done.</li>
      <li>Cards have a due date, a priority, a checklist and notes. There’s no assignee: they’re always yours. No comments either: it’s just for you.</li>
      <li><b>My Tasks</b> lists them too, tagged “My board”, by date. Don’t want that? Turn it off on your profile (your picture) or in the board’s ⋯ menu.</li>
      <li>Ready to share one? Open it, ⋯ → <b>Move to a project</b>. It becomes a normal project task. Project tasks never move onto your board.</li></ul></section>
    <section class="card-sec"><h2>Team views</h2><ul class="steps">
      <li><b>Workload</b>: everyone’s open work for this week and the next three, against their weekly capacity. Drag a task to someone with room (or use its ⋯ menu). Give tasks an <b>effort</b> (S, M, L, XL) for a truer picture.</li>
      <li><b>Content calendar</b>: everything due or going live, across your projects. Give a task a <b>go-live date</b> and a <b>channel</b> to see it there. Filter by vertical, region, channel or project; colour by project or channel.</li>
      <li><b>Portfolio</b>: every project’s latest status update, owner, progress and next due date. Post updates in a project’s <b>Updates</b> tab; “Draft from this week” writes a first version from what happened.</li></ul></section>
    <section class="card-sec"><h2>Do more at once</h2><ul class="steps">
      <li><b>Bulk edit</b>: tick tasks in List (or Board: <b>Select</b>), Shift+click for a range, then change them together from the bar at the bottom. <b>Undo</b> puts them back.</li>
      <li><b>Custom fields</b>: project admins add them in the project’s ⋯ menu. They show as List columns, in each task, and as filters under <b>More</b>, and go with the project when you save it as a template.</li>
      <li><b>Automations</b>: in the project’s ⋯ menu, switch on what should happen by itself, like “When a task moves to Review, give it to the approver”. The task’s history says when a rule did something.</li>
      ${state.me.features && state.me.features.ai ? html`<li><b>AI help</b>: “Suggest steps from the brief” in a task, “Summarise” on a long thread, and “What changed while I was away?” on My Tasks. It’s always a draft you check and accept; it never changes anything by itself.</li>` : ''}</ul></section>
    <section class="card-sec"><h2>Quick add</h2><p>Press <kbd>Q</kbd> and type the task the way you’d say it. The date, priority and tags are picked out for you:</p>
      <ul class="examples"><li><code>Send the deck to Sam fri</code> → due this Friday</li><li><code>Book photographer next week #events</code> → next Monday, tagged events</li>
      <li><code>Approve banner tomorrow !high</code> → tomorrow, high priority</li><li><code>Report in 3 days</code>, <code>Dec 12</code>, <code>12/31</code>, <code>eom</code></li></ul></section>
    <section class="card-sec"><h2>Keyboard shortcuts</h2><table class="keys"><caption class="sr">Keyboard shortcuts</caption><tbody>${keys.map(([k, d]) => html`<tr><th scope="row"><kbd>${k}</kbd></th><td>${d}</td></tr>`)}</tbody></table></section>
    <section class="card-sec"><h2>Who sees what</h2><p>Workspace <b>members</b> see every project except private ones; <b>guests</b> see only the projects they’re added to. In a project, <b>viewers</b> can read and comment, <b>members</b> can change tasks, <b>admins</b> manage the project. Nothing is ever deleted for good: the trash keeps it, and you can restore it.</p></section>
    <section class="card-sec"><h2>Marketing Requests and the Asset Library</h2><p>An <b>approved marketing request</b> becomes a project here, with the brief (folded at the top of the project, read only), its files, the due date and the people. The requester sees its progress on their request. When every task is done, the person on it is reminded to deliver the work in Marketing Requests.</p>
      <p>On a task, <b>Link an asset</b> from the Asset Library (paste its link or pick one you can see). The task shows its version, review state and comments; <b>Review in Asset Library</b> opens the review. When the asset is approved there, the task moves to Done; if changes are requested, it moves back to Doing and the assignee hears about it. If you move the task yourself afterwards, it stays where you put it.</p></section>
    <section class="card-sec"><h2>Desktop app</h2><div data-install-slot></div></section>
    <section class="card-sec"><h2>Still stuck?</h2><p>Use the <b>Feedback</b> tab on the right edge of the page: tell us what you expected, and we’ll fix it.</p>
      <button type="button" class="btn" data-tour>Take the tour</button></section>
  </div>`);
  installCard($('[data-install-slot]', main));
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
    ${p ? (p.is_personal ? html`<a class="proj-chip mine" href="/board" data-link>${icon('lock', 11)}<span>My board</span></a>` : html`<a class="proj-chip" href="/p/${p.id}" data-link>${projectDot(p.color)}<span>${p.name}</span></a>`) : ''}${dueChip(t)}</span></li>`; })}</ul>`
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
