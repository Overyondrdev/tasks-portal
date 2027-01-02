// Hand-offs (owner, 31 Dec 2026: "hand off the baton and ask for help when needed"; src/asks.js). You plan and give
// work to the people under you; everyone else you ask for help, and they say yes, pass the baton to someone better
// placed, or say no with a reason. Nobody picks dates (owner, 31 Dec 2026: "the dates should be based on time and
// workload"): you say when you need it and the system shows when they can really finish, with what's on their plate
// and why those dates matter (GET /api/plate; owner: "allowing people to see the summary of what's on that person's
// plate is a better way to show the workload"). Managers see what's been asked of
// their team (My team) and can answer for them. Also: the panel's hand-off block and the "Ask for help" dialog on a My
// board card (it becomes a workflow; src/workflows.js).
import { api, avatar, changed, dialog, fmtAgo, html, nameOf, raw, render, state, toast, today, icon } from './core.js';

const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '');
const STATUS = { pending: 'Waiting', accepted: 'Taken', declined: 'Said no', passed: 'Passed on', withdrawn: 'Withdrawn' };

/** Who I can give work to (people under me), from Marketing Requests' reporting lines; loaded once. */
let linesP = null;
export function myLines() {
  if (!linesP) linesP = api('lines/me').catch(() => ({ under: [], above: [], known: false }));
  return linesP;
}
export async function canGive(email) {
  if (!email || email === state.me.email) return true;
  return (await myLines()).under.includes(email);
}

/** One line saying what a request is ("Cy asks for your help, needed Fri, Jan 17; your work reaches it Thu, Jan 16"). */
export function askLine(a, me = state.me.email) {
  const need = a.due_date ? `needed ${fmtDate(a.due_date)}` : '';
  const plan = a.plan_due ? `${a.to === me ? 'your work reaches it' : 'their work reaches it'} ${fmtDate(a.plan_due)}${a.due_date && a.plan_due > a.due_date ? ' (late)' : ''}` : '';
  const when = [need, plan].filter(Boolean).join('; ');
  if (a.to === me) return a.kind === 'help' ? `${nameOf(a.from)} asks you to help with this task` : `${nameOf(a.from)} asks for your help${when ? `: ${when}` : ''}`;
  if (a.from === me) return `Asked ${nameOf(a.to)} for help${when ? `: ${when}` : ''}`;
  return `${nameOf(a.from)} asked ${nameOf(a.to)} for help${when ? `: ${when}` : ''}`;
}

/** The buttons for a request, for whoever is looking (the person asked, their manager, or the asker). */
export function askButtons(a, { onBehalf = false } = {}) {
  const me = state.me.email;
  if (a.status && a.status !== 'pending') return '';
  if (a.from === me) return html`<button type="button" class="btn sm" data-ask="withdraw" data-ask-id="${a.id}">Withdraw</button>`;
  if (a.to === me || onBehalf) {
    return html`<button type="button" class="btn sm primary" data-ask="accept" data-ask-id="${a.id}">${onBehalf ? `Yes for ${nameOf(a.to).split(' ')[0]}` : a.kind === 'help' ? 'I’ll help' : 'I’ll take it'}</button>
      <button type="button" class="btn sm" data-ask="pass" data-ask-id="${a.id}">Pass it on</button>
      <button type="button" class="btn sm" data-ask="decline" data-ask-id="${a.id}">Say no</button>`;
  }
  return '';
}

/** Run a request button: a short dialog where it needs one, then the answer. Resolves true when something changed. */
export async function runAsk(btn, ask) {
  const action = btn.dataset.ask;
  const send = async (body, msg) => {
    try {
      const r = await api(`asks/${ask.id}`, { method: 'POST', body: { action, ...body } });
      toast(msg(r));
      changed('asks');
      return true;
    } catch (e) { toast(e.message, { error: true }); return false; }
  };
  if (action === 'withdraw') return send({}, () => 'Withdrawn.');
  const form = (title, fields, yes, setup = null) => new Promise((resolve) => {
    let out = null;
    const { el, close } = dialog({ title, body: html`<form class="ask-form">${fields}<div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">${yes}</button></div></form>`, onClose: () => resolve(out) });
    if (setup) setup(el);
    let picked = null;
    el.addEventListener('people:select', (e) => { if (e.detail && e.detail.email) { picked = e.detail.email; if (e.detail.name) state.names.set(e.detail.email, e.detail.name); } });
    el.querySelector('[data-no]').addEventListener('click', close);
    el.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      out = { ...Object.fromEntries(f), ...(picked ? { to: picked } : {}) };
      close();
    });
  });
  if (action === 'accept' && ask.kind === 'help') {
    // Helping with someone's task: you join its contributors; the task and its dates stay with them.
    return send({}, () => `You’re helping with ${ask.task ? ask.task.title : 'it'}.`);
  }
  if (action === 'accept') {
    // The size comes from similar finished work (src/learn.js) when there is any; you can change it if this one is
    // different. Asked only when there's no history. Its date follows from your workload.
    const onBehalf = ask.to !== state.me.email;
    const taskId = ask.task ? ask.task.id : ask.task_id;
    const est = taskId ? (await api(`estimate?task=${encodeURIComponent(taskId)}&who=${encodeURIComponent(ask.to)}`).catch(() => ({}))).estimate : null;
    const near = (p) => SIZES.reduce((best, [v]) => (Math.abs(Number(v) - p) < Math.abs(Number(best) - p) ? v : best), SIZES[0][0]);
    const v = await form(onBehalf ? `Take it on for ${nameOf(ask.to).split(' ')[0]}` : 'Take it on', html`${est ? html`<p class="fit-line ok">${icon('pulse', 14)} From ${est.own ? `${onBehalf ? 'their' : 'your'} own ` : ''}${est.n} ${est.basis}: usually about <b>${est.days} working ${est.days === 1 ? 'day' : 'days'}</b>.</p>` : ''}
      <div class="field"><label for="ask-size">How big is it?</label>
      <select id="ask-size" name="effort" class="input" ${est ? '' : raw('required')}>${est ? '' : html`<option value="">Choose a size</option>`}${SIZES.map(([val, l]) => html`<option value="${val}" ${est && near(est.points) === val ? raw('selected') : ''}>${l}</option>`)}</select>
      <p class="hint">${est ? 'Change it only if this one is different.' : 'There’s no history for work like this yet, so say how big it is.'}</p></div>
      <p class="hint" data-due-preview></p>`, 'I’ll take it', async (el) => {
      const preview = async (val) => {
        const p = await loadPlate(ask.to, { task: taskId, effort: val, needed: ask.due_date });
        if (p && p.landing) render(el.querySelector('[data-due-preview]'), html`Due <b>${fmtDate(p.landing.finish)}</b> from ${onBehalf ? 'their' : 'your'} workload${ask.due_date && p.landing.finish > ask.due_date ? html`, after the ${fmtDate(ask.due_date)} needed: ${onBehalf ? 'their' : 'your'} manager will see it` : ''}.`);
      };
      const sel = el.querySelector('#ask-size');
      sel.addEventListener('change', (e) => preview(e.target.value));
      if (sel.value) preview(sel.value);
    });
    if (!v) return false;
    const changed = !est || (v.effort && v.effort !== near(est.points));
    return send(changed && v.effort ? { effort: Number(v.effort) } : {}, (r) => `It’s yours, due ${fmtDate(r.due_date)} from your workload.${r.late ? ' That’s after the date needed: your manager will see it.' : ''}`);
  }
  if (action === 'pass') {
    const v = await form('Pass the baton', html`<div class="field"><label for="ask-to">Who’s better placed?</label>
      <input id="ask-to" class="input" type="email" data-people placeholder="Start typing a name" autocomplete="off" required /></div>
      <p class="hint">If they report to you, it’s theirs straight away. Otherwise they’re asked, from ${nameOf(ask.from)}.</p>`, 'Pass it on');
    if (!v) return false;
    if (!v.to) { toast('Pick someone from the list.', { error: true }); return false; }
    return send({ to: v.to }, (r) => (r.assigned ? `Handed to ${nameOf(r.assigned)}.` : `Passed on: ${nameOf(v.to)} is asked.`));
  }
  if (action === 'decline') {
    if (ask.kind === 'date') return send({ reason: 'The date stays.' }, () => 'The date stays.');
    const v = await form('Say no', html`<div class="field"><label for="ask-why">Why, in a few words</label>
      <input id="ask-why" name="reason" class="input" maxlength="300" required placeholder="e.g. On the launch until the 20th" /></div>
      <p class="hint">${nameOf(ask.from)} sees this, and can ask someone else.</p>`, 'Say no');
    return v ? send({ reason: v.reason }, () => 'Said no. Thanks for letting them know.') : false;
  }
  return false;
}

/** Someone's plate (GET /api/plate): what they're working on, in order, when each will really be done and why it matters. */
export function loadPlate(email, { task = null, effort = null, needed = null } = {}) {
  const q = new URLSearchParams({ email });
  if (task) q.set('task', task);
  if (effort != null && effort !== '') q.set('effort', effort);
  if (needed) q.set('needed', needed);
  return api(`plate?${q}`).catch(() => null);
}

/** The plate as a list. compact: the first few items (the ask/assign check). */
export function plateView(p, { compact = false } = {}) {
  if (!p) return '';
  const who = p.person.name || nameOf(p.person.email);
  // Work you can't see (their own to-dos, private projects) folds into one line where it sits in their order.
  const folded = [];
  for (const i of p.items) {
    const prev = folded[folded.length - 1];
    if (!i.id && prev && !prev.id) { prev.n += 1; prev.points += i.points; prev.finish = i.finish; prev.late = prev.late || i.late; continue; }
    folded.push(i.id ? i : { ...i, n: 1, title: 'Their own to-dos and private work' });
  }
  const items = compact ? folded.slice(0, 6) : folded;
  const nice = (w) => w.replace(/\d{4}-\d{2}-\d{2}/g, (d) => fmtDate(d));
  const sum = p.items.length
    ? `${p.items.length} open ${p.items.length === 1 ? 'task' : 'tasks'}, about ${p.weeks_of_work} ${p.weeks_of_work === 1 ? 'week' : 'weeks'} of work at ${p.capacity} points a week (${p.capacity_source === 'learned' ? 'what they really finish, last 8 weeks' : p.capacity_source === 'set' ? 'set by their manager' : 'the team default until there’s history'})${p.late ? `; ${p.late} won’t make ${p.late === 1 ? 'its date' : 'their dates'}` : ''}.`
    : 'Nothing open right now.';
  return html`<div class="plate"><p class="plate-sum"><b>On ${who.split(' ')[0]}’s plate:</b> ${sum}</p>
    ${items.length ? html`<ol class="plate-list">${items.map((i) => html`<li class="${i.late ? 'is-late' : ''}">
      <span class="pl-main">${i.id ? html`<button type="button" class="linkish pl-title" data-open="${i.id}">${i.title}</button>` : html`<span class="pl-title muted">${i.title}${i.n > 1 ? ` (${i.n})` : ''}</span>`}
        ${i.project_name ? html`<span class="pl-proj">${i.project_name}</span>` : ''}
        ${i.why.length ? html`<span class="pl-why">${i.why.map(nice).join(' · ')}</span>` : ''}
        ${i.size === 'learned' ? html`<span class="pl-proj" title="${i.size_basis || ''}">Size learned: ${i.size_basis || 'from similar tasks'}</span>` : i.size === 'unsized' ? html`<span class="pl-proj">Not sized yet (no similar work to learn from)</span>` : ''}</span>
      <span class="pl-dates">${i.due_date ? html`<span>Due ${fmtDate(i.due_date)}</span>` : html`<span class="muted">No date</span>`}
        <span class="${i.late ? 'pl-late' : 'pl-ok'}">done by ${fmtDate(i.finish)}${i.late ? ' (late)' : ''}</span></span></li>`)}</ol>` : ''}
    ${compact && folded.length > items.length ? html`<p class="hint">and ${folded.length - items.length} more.</p>` : ''}
    ${p.history && p.history.length ? html`<div class="plate-hist"><p class="plate-sum"><b>How long ${who.split(' ')[0]}’s work really takes</b> (finished in the last 4 months, from starting it to done):</p>
      <ul>${p.history.map((h) => html`<li><span>${SIZE_NAME[h.effort] || `${h.effort} points`}</span><span>${h.avg_days} working ${h.avg_days === 1 ? 'day' : 'days'} on average</span><span class="muted">${h.n} ${h.n === 1 ? 'task' : 'tasks'}</span></li>`)}</ul>
      <p class="hint">Sizes are ${who.split(' ')[0]}’s own. If these don’t match, their manager can adjust sizes or the weekly capacity on Workload.</p></div>` : ''}
    <p class="hint">Dates come from ${who.split(' ')[0]}’s workload. ${p.person.manager ? `${p.person.manager_name || nameOf(p.person.manager)} (their manager) and each project’s owners can change them.` : 'Each project’s owners can change them.'}</p></div>`;
}

/** A person's plate in a dialog (the Workload page, Hand-offs). */
export async function openPlate(email, { openTask } = {}) {
  const p = await loadPlate(email);
  if (!p) { toast('Couldn’t load their work just now.', { error: true }); return; }
  const { el, close } = dialog({ title: `What ${(p.person.name || nameOf(email)).split(' ')[0]} is working on`, wide: true, body: plateView(p) });
  el.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o && openTask) { close(); openTask(o.dataset.open); }
  });
}

const SIZE_NAME = { 1: 'Small', 3: 'Medium', 5: 'Large', 8: 'Extra large' };
const SIZES = [['1', 'Small (an hour or two)'], ['3', 'Medium (half a day to a day)'], ['5', 'Large (two or three days)'], ['8', 'Extra large (a week)']];

/**
 * Before work goes to someone (asking for help, or giving it to someone under you): how big it is and when it's
 * needed; the system shows when they can really finish and, if that's too late, who can. Resolves
 * { to, needed, effort, note } or null.
 */
export function fitDialog({ task, to, mode }) {
  return new Promise((resolve) => {
    let out = null;
    let who = to;
    const ask = mode === 'ask';
    const { el, close } = dialog({
      title: ask ? `Ask ${nameOf(to).split(' ')[0]} for help` : `Give it to ${nameOf(to).split(' ')[0]}`,
      body: html`<form class="ask-form">
        <div class="field"><label for="fit-need">Needed by</label><input id="fit-need" name="needed" class="input" type="date" min="${today()}" value="${task.due_date || ''}" /></div>
        ${ask ? html`<div class="field"><label for="fit-note">A note for them</label><input id="fit-note" name="note" class="input" maxlength="300" placeholder="What you need, in a sentence" /></div>` : ''}
        <div class="fit-out" data-fit aria-live="polite"></div>
        <div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary" data-go>${ask ? 'Ask for help' : 'Give it to them'}</button></div></form>`,
      onClose: () => resolve(out),
    });
    const f = el.querySelector('form');
    const show = async () => {
      const v = Object.fromEntries(new FormData(f));
      const p = await loadPlate(who, { task: task.id, needed: v.needed || null });
      const box = el.querySelector('[data-fit]');
      if (!p || !p.landing) { render(box, plateView(p, { compact: true })); return; }
      const l = p.landing;
      const first = nameOf(who).split(' ')[0];
      const clear = l.after ? `The ${l.after} ${l.after === 1 ? 'task' : 'tasks'} due before ${v.needed ? fmtDate(v.needed) : 'it'} ${l.after === 1 ? 'is' : 'are'} done by ${fmtDate(l.start)}` : `Nothing is due before ${v.needed ? fmtDate(v.needed) : 'it'}`;
      const tight = v.needed && l.start >= v.needed;
      render(box, html`<p class="fit-line ${tight ? 'late' : 'ok'}">${icon(tight ? 'alert' : 'check', 14)} ${clear}, so ${first} can start it ${l.after ? 'then' : 'now'}. ${first} says how big it is when they take it, and its date follows from that${tight ? `. That leaves no room before ${fmtDate(v.needed)}: ${first}’s manager or the project owners can change what comes first.` : '.'}</p>${plateView(p, { compact: true })}`);
    };
    f.addEventListener('change', show);
    el.querySelector('[data-no]').addEventListener('click', close);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      out = { to: who, needed: v.needed || null, note: v.note || '' };
      close();
    });
    show();
  });
}

/** The hand-off block in the task panel: open requests on this task, with their buttons. */
export function handoffBlock(asks, { under = [] } = {}) {
  if (!asks || !asks.length) return '';
  return html`<div class="handoff" role="group" aria-label="Hand-offs on this task">${asks.map((a) => html`<div class="ho-row">
    ${avatar(a.to === state.me.email ? a.from : a.to, { size: 'sm' })}
    <p class="ho-line">${askLine(a)}${a.note ? html`<span class="ho-note">“${a.note}”</span>` : ''}<span class="ho-when">${fmtAgo(a.created_at)}</span></p>
    <span class="ho-btns">${askButtons(a, { onBehalf: under.includes(a.to) })}</span></div>`)}</div>`;
}

/** "Ask for help" on a My board card: it becomes a workflow you run, with the people you ask or invite. */
export function askForHelpDialog(task, { go }) {
  let askTo = null;
  const invites = new Map();
  const { el, close } = dialog({
    title: 'Ask for help',
    body: html`<form class="ask-form"><p class="hint">“${task.title}” becomes a workflow you run. You can let the people you invite change its settings.</p>
      <div class="field"><label for="help-to">Who can help?</label><input id="help-to" class="input" type="email" data-people data-role="ask" placeholder="Start typing a name" autocomplete="off" /></div>
      <div class="field"><label for="help-due">Needed by</label><input id="help-due" name="due_date" class="input" type="date" min="${today()}" /></div>
      <div data-help-fit aria-live="polite"></div>
      <div class="field"><label for="help-note">A note for them</label><input id="help-note" name="note" class="input" maxlength="300" placeholder="What you need, in a sentence" /></div>
      <div class="field"><label for="help-invite">Invite others to work on it too</label><input id="help-invite" class="input" type="email" data-people data-role="invite" placeholder="Optional" autocomplete="off" />
        <p class="chips" data-invites></p></div>
      <p class="hint" data-help-note></p>
      <div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">Ask for help</button></div></form>`,
  });
  const note = el.querySelector('[data-help-note]');
  el.addEventListener('people:select', async (e) => {
    const { email, name } = e.detail || {};
    if (!email) return;
    if (name) state.names.set(email, name);
    if (e.target.dataset.role === 'invite') {
      invites.set(email, name || email);
      e.target.value = '';
      render(el.querySelector('[data-invites]'), html`${[...invites].map(([em, n]) => html`<span class="chip">${n} <button type="button" class="icon-btn xs" data-uninvite="${em}" aria-label="Don’t invite ${n}">${icon('x', 12)}</button></span>`)}`);
      return;
    }
    askTo = email;
    note.textContent = (await canGive(email)) ? `${nameOf(email)} reports to you, so it’s theirs straight away.` : `${nameOf(email)} gets a request: they can take it, pass it on or say no.`;
    helpFit();
  });
  const helpFit = async () => {
    if (!askTo) return;
    const f = Object.fromEntries(new FormData(el.querySelector('form')));
    const p = await loadPlate(askTo, { needed: f.due_date || null });
    if (!p) return;
    const l = p.landing;
    const first = nameOf(askTo).split(' ')[0];
    render(el.querySelector('[data-help-fit]'), html`${l ? html`<p class="fit-line ${f.due_date && l.start >= f.due_date ? 'late' : 'ok'}">${l.after ? `Their ${l.after} ${l.after === 1 ? 'task' : 'tasks'} due first ${l.after === 1 ? 'is' : 'are'} done by ${fmtDate(l.start)}.` : 'Nothing is due before it.'} ${first} sizes it when they take it; its date follows.</p>` : ''}${plateView(p, { compact: true })}`);
  };
  el.querySelector('form').addEventListener('change', helpFit);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-uninvite]');
    if (b) { invites.delete(b.dataset.uninvite); b.parentElement.remove(); }
  });
  el.querySelector('[data-no]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!askTo && !invites.size) { toast('Pick someone to ask or invite.', { error: true }); return; }
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api(`tasks/${task.id}/share`, { method: 'POST', body: { invite: [...invites.keys()], ...(askTo ? { ask: { to: askTo, due_date: f.due_date || null, note: f.note || '' } } : {}) } });
      close();
      toast(askTo ? `Asked ${nameOf(askTo)} for help. “${task.title}” is now a workflow you run.` : `“${task.title}” is now a workflow you run.`);
      changed('projects');
      go(`/p/${r.project_id}`);
    } catch (err) { toast(err.message, { error: true }); }
  });
}

// ---------------------------------------------------------------- the Hand-offs page (/handoffs)

export async function renderHandoffs(main, { openTask }) {
  const tab = new URLSearchParams(location.search).get('tab') || 'mine';
  render(main, html`<header class="page-head"><p class="eyebrow">Hand-offs</p><h1 id="page-title" tabindex="-1">Hand off the baton</h1>
    <p class="lede">See what’s on each other’s plates and why the dates matter. Ask for help when you need it.</p></header>
    <div class="skel">${[1, 2, 3].map(() => html`<div class="skel-row tall"></div>`)}</div>`);
  const [data, open] = await Promise.all([api('asks'), api('workflows/joinable').catch(() => ({ workflows: [] }))]);
  for (const [e, n] of Object.entries(data.names || {})) state.names.set(e, n);
  const tabs = [['mine', 'Asked of me', data.mine.filter((a) => a.status === 'pending').length], ['sent', 'I asked', data.sent.filter((a) => a.status === 'pending').length],
    ...(data.manages ? [['team', 'My team', data.team.filter((a) => a.status === 'pending').length]] : [])];
  const list = tab === 'team' && data.manages ? data.team : tab === 'sent' ? data.sent : data.mine;
  const draw = () => render(main, html`<header class="page-head"><p class="eyebrow">Hand-offs</p><h1 id="page-title" tabindex="-1">Hand off the baton</h1>
    <p class="lede">See what’s on each other’s plates and why the dates matter. Ask for help when you need it.</p></header>
    <nav class="seg" aria-label="Show">${tabs.map(([k, label, n]) => html`<a href="/handoffs${k === 'mine' ? '' : `?tab=${k}`}" data-link class="seg-btn" ${tab === k ? raw('aria-current="true"') : ''}>${label}${n ? html` <span class="count-pill">${n}</span>` : ''}</a>`)}</nav>
    ${tab === 'team' ? html`<p class="hint">What’s been asked of the people under you. Protect their time: answer for them, pass it to someone else, or leave it to them.</p>` : ''}
    ${list.length ? html`<ul class="ho-list">${list.map((a) => html`<li class="ho-item${a.status === 'pending' ? '' : ' is-done'}">
      <span class="ho-who">${avatar(tab === 'mine' ? a.from : a.to)}</span>
      <div class="ho-main"><button type="button" class="linkish ho-task" data-open="${a.task.id}">${a.task.title}</button>
        <p class="ho-line">${askLine(a)}${a.note ? html` <span class="ho-note">“${a.note}”</span>` : ''}</p>
        <p class="ho-foot"><button type="button" class="linkish" data-plate="${tab === 'mine' ? a.to : a.to}">What’s on ${nameOf(a.to).split(' ')[0]}’s plate</button> · <span>${a.task.project_name}</span> · <time datetime="${a.created_at}">${fmtAgo(a.created_at)}</time>${a.status !== 'pending' ? html` · <b>${STATUS[a.status]}</b>${a.reason ? `: ${a.reason}` : ''}${a.answered_by && a.answered_by !== a.to && a.answered_by !== a.from ? ` (by ${nameOf(a.answered_by)})` : ''}` : ''}</p></div>
      <span class="ho-btns">${askButtons(a, { onBehalf: tab === 'team' })}</span></li>`)}</ul>`
      : html`<div class="empty teach"><h2>${tab === 'sent' ? 'You haven’t asked anyone' : tab === 'team' ? 'Nothing asked of your team' : 'Nothing waiting for you'}</h2>
        <p>${tab === 'sent' ? 'When you need help, pick someone as the assignee or use “Ask for help” on a card on My board. People under you get the work straight away; anyone else is asked.' : 'When someone asks for your help, it shows here and in your Inbox.'}</p></div>`}
    ${open.workflows.length ? html`<section class="ho-open"><h2>Open workflows you can join</h2><p class="hint">Started from someone’s board. Join to help; its owner can remove people.</p>
      <ul class="ho-wf">${open.workflows.map((w) => html`<li><span class="y-sb-sq pc-${w.color || 'forest'}" aria-hidden="true"></span><a href="/p/${w.id}" data-link>${w.name}</a><span class="muted">${nameOf(w.owner_email)}</span>
        <button type="button" class="btn sm" data-join="${w.id}">Join</button></li>`)}</ul></section>` : ''}`);
  draw();
  main.onclick = async (e) => {
    const o = e.target.closest('[data-open]');
    if (o) return openTask(o.dataset.open);
    const pl = e.target.closest('[data-plate]');
    if (pl) return openPlate(pl.dataset.plate, { openTask });
    const j = e.target.closest('[data-join]');
    if (j) {
      try { await api(`projects/${j.dataset.join}/join`, { method: 'POST' }); toast('Joined. You can pick up tasks there.'); changed('projects'); return renderHandoffs(main, { openTask }); } catch (err) { return toast(err.message, { error: true }); }
    }
    const b = e.target.closest('[data-ask]');
    if (!b) return;
    const a = [...data.mine, ...data.sent, ...data.team].find((x) => x.id === b.dataset.askId);
    if (a && (await runAsk(b, a))) renderHandoffs(main, { openTask });
  };
}
