// Team workload: each person's load this week and the next three, as a bar per week (effort points against their
// weekly capacity, and the number of tasks). Rows over capacity open by default to show their tasks. Drag a task to
// another person (and/or week) to hand it over (keyboard: focus a task, Space, arrows: up/down another person,
// left/right another week, Space drops; or use its "Move to" menu). Filter by project, vertical and team (in the URL).
// Managers see the whole team; members see themselves and the people in their projects (the Worker decides).
import { $, api, announce, avatar, dialog, html, icon, local, nameOf, raw, render, state, toast, changed, plural } from './core.js';
import { sortable } from './dnd.js';
import { fill, moveTo } from './workload.js';
import { fmtDay } from './calendar.js';
import { VERTICAL_LABEL, VERTICALS, effortLabel } from './fields.js';
import { popMenu } from './project.js';
import { openPlate } from './handoffs.js';

let dnd = null;
let data = null;
let ctxRef = null;

const weekName = (i, w) => (i === 0 ? 'This week' : i === 1 ? 'Next week' : `Week of ${fmtDay(w.start, { month: 'short', day: 'numeric' })}`);

export async function renderWorkload(main, ctx) {
  ctxRef = ctx;
  const sp = new URLSearchParams(location.search);
  const q = { workspace: state.wsId || '', project: sp.get('project') || '', vertical: sp.get('vertical') || '', team: sp.get('team') || '' };
  render(main, html`<header class="page-head"><p class="eyebrow">Team</p><h1 id="page-title" tabindex="-1">Workload</h1></header><div class="skel">${[1, 2, 3, 4].map(() => html`<div class="skel-row tall"></div>`)}</div>`);
  data = await api(`workload?${new URLSearchParams({ ...q, today: new Date().toISOString().slice(0, 10) })}`);
  for (const r of data.rows) if (r.name) state.names.set(r.email, r.name);
  draw(main, q);
}

let curQ = null;
function draw(main, q) {
  curQ = q;
  const sp = new URLSearchParams(location.search);
  const narrow = window.matchMedia('(max-width: 760px)').matches;
  const wk = Math.min(3, Math.max(0, Number(sp.get('week') || 0)));
  const weeks = narrow ? [wk] : [0, 1, 2, 3];
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const projects = new Map(data.projects.map((p) => [p.id, p]));
  const open = local.get('workload.open', {});
  const link = (patch) => { const s = new URLSearchParams(location.search); for (const [k, v] of Object.entries(patch)) { if (v !== '' && v != null) s.set(k, v); else s.delete(k); } const x = s.toString(); return `/workload${x ? `?${x}` : ''}`; };
  const isOpen = (r) => (r.email in open ? open[r.email] : r.over.some(Boolean));
  const editable = (t) => { const p = projects.get(t.project_id); return p && ['edit', 'manage'].includes(p.level); };
  const sel = (name, label, list, labels) => html`<label class="sr" for="wl-${name}">${label}</label><select id="wl-${name}" name="${name}" class="input sel sm${q[name] ? ' set' : ''}"><option value="">${label}: all</option>${list.map((v) => html`<option value="${v}" ${q[name] === v ? raw('selected') : ''}>${labels[v] || v}</option>`)}</select>`;
  const cell = (r, i) => {
    const w = r.weeks[i];
    const pct = Math.round(fill(w.points, r.capacity) * 100);
    const over = r.over[i];
    const room = r.capacity - w.points;
    const words = w.count ? `${plural(w.count, 'task')} · ${w.points}/${r.capacity} pts` : 'Free';
    return html`<div class="wl-cell${over ? ' over' : ''}" role="group" aria-label="${nameOf(r.email)}, ${weekName(i, data.weeks[i])}: ${words}${over ? `, over by ${-room}` : ''}">
      <div class="wl-meter" aria-hidden="true"><span class="wl-fill" data-w="${Math.min(100, pct / 1.5)}%"></span><span class="wl-cap"></span></div>
      <p class="wl-words"><span>${words}</span>${over ? html`<b class="wl-over">Over by ${-room}</b>` : w.count && room > 0 ? html`<span class="wl-room">${room} free</span>` : ''}</p>
      <div class="wl-tasks${isOpen(r) ? '' : ' closed'}" data-drop="${r.email}|${i}" data-slot>${isOpen(r) ? w.tasks.map((id) => chip(tasks.get(id), editable)) : ''}${isOpen(r) && !w.tasks.length ? html`<p class="wl-empty" data-drop-end>Drop a task here</p>` : ''}</div>
    </div>`;
  };
  render(main, html`<header class="page-head"><p class="eyebrow">Team</p><div class="ph-row"><h1 id="page-title" tabindex="-1">Workload</h1>
      <div class="ph-actions">${data.can_manage ? html`<button type="button" class="btn sm" data-capacity>Capacity</button>` : ''}</div></div>
    <p class="lede">${data.scope === 'team' ? 'Open work by week, against capacity.' : 'Your work and your projects’ people, by week.'} Drag a task to someone with room.</p>
    <form class="filterbar" data-wlf aria-label="Filter the workload">
      ${sel('project', 'Project', data.projects.map((p) => p.id), Object.fromEntries(data.projects.map((p) => [p.id, p.name])))}
      ${sel('vertical', 'Vertical', VERTICALS, VERTICAL_LABEL)}
      ${data.teams.length ? sel('team', 'Team', data.teams, {}) : ''}
      ${q.project || q.vertical || q.team ? html`<a class="linkish" href="/workload" data-link>Clear</a>` : ''}
      ${narrow ? html`<span class="seg" role="group" aria-label="Week">${[0, 1, 2, 3].map((i) => html`<a class="seg-btn" href="${link({ week: i || '' })}" data-link ${i === wk ? raw('aria-current="true"') : ''}>${i === 0 ? 'This' : i === 1 ? 'Next' : `+${i}`}</a>`)}</span>` : ''}
    </form></header>
  <p id="wl-help" class="sr">Press Space on a task to pick it up; arrow keys up and down move it to another person, left and right to another week; Space drops it there.</p>
  ${data.rows.length ? html`<div class="wl" data-wl data-weeks="${weeks.length}">
    <div class="wl-head" aria-hidden="true"><span>Person</span>${weeks.map((i) => html`<span>${weekName(i, data.weeks[i])}<small>${fmtDay(data.weeks[i].start, { month: 'short', day: 'numeric' })} – ${fmtDay(data.weeks[i].end, { month: 'short', day: 'numeric' })}</small></span>`)}</div>
    ${data.rows.map((r) => html`<section class="wl-row${r.over.some(Boolean) ? ' has-over' : ''}" aria-labelledby="wl-${r.email}">
      <div class="wl-who">${avatar(r.email)}<span class="wl-name"><b id="wl-${r.email}">${nameOf(r.email)}${r.email === state.me.email ? ' (you)' : ''}</b><small>${[r.team, `${r.capacity} pts a week`].filter(Boolean).join(' · ')}${r.undated ? ` · ${r.undated} with no date` : ''}</small></span>
        <button type="button" class="linkish small wl-toggle" data-toggle="${r.email}" aria-expanded="${isOpen(r) ? 'true' : 'false'}">${isOpen(r) ? 'Hide tasks' : 'Show tasks'}</button>
        <button type="button" class="linkish small wl-plate" data-plate="${r.email}">What’s on ${r.email === state.me.email ? 'my' : `${nameOf(r.email).split(' ')[0]}’s`} plate</button></div>
      ${weeks.map((i) => cell(r, i))}
    </section>`)}
  </div>` : html`<div class="empty teach"><h2>No one to show</h2><p>Try clearing the filters.</p></div>`}`);

  if (dnd) dnd.destroy();
  dnd = null;
  const root = $('[data-wl]', main);
  if (root) {
    dnd = sortable(root, {
      containers: '[data-drop]', items: '[data-drag]', grid: weeks.length,
      label: (id) => `“${(tasks.get(id) || {}).title || 'task'}”`,
      where: (key) => { const [email, i] = key.split('|'); return `${nameOf(email)}, ${weekName(Number(i), data.weeks[Number(i)])}`; },
      onDrop: ({ id, from, to }) => move(main, q, id, from, to),
    });
  }
  if (main.dataset.wired) return;
  main.dataset.wired = '1';
  main.addEventListener('change', (e) => { if (e.target.closest('[data-wlf]')) ctxRef.go(link({ [e.target.name]: e.target.value }), { replace: true }); });
  main.addEventListener('click', (e) => {
    const pl = e.target.closest('[data-plate]');
    if (pl) { openPlate(pl.dataset.plate, { openTask: ctxRef && ctxRef.openTask }); return; }
    const t = e.target.closest('[data-toggle]');
    // This listener is added once per page, so it reads the CURRENT state (the button's aria-expanded), never the first
    // draw's snapshot (which made Show/Hide work only once).
    if (t) { const o = local.get('workload.open', {}); const email = t.dataset.toggle; o[email] = t.getAttribute('aria-expanded') !== 'true'; local.set('workload.open', o); draw(main, curQ); const again = $(`[data-toggle="${CSS.escape(email)}"]`, main); if (again) again.focus(); announce(o[email] ? `Showing ${nameOf(email)}’s tasks.` : `Hiding ${nameOf(email)}’s tasks.`); return; }
    if (e.target.closest('[data-capacity]')) { capacityDialog(main, curQ); return; }
    const m = e.target.closest('[data-move]');
    if (m) { moveMenu(main, curQ, m); return; }
    const o = e.target.closest('[data-open]');
    if (o && !document.documentElement.classList.contains('dragging')) ctxRef.openTask(o.dataset.open);
  });
  main.addEventListener('keydown', (e) => {
    const c = e.target.closest && e.target.closest('[data-open]');
    if (e.key === 'Enter' && c && e.target === c && !c.classList.contains('lifted')) { e.preventDefault(); ctxRef.openTask(c.dataset.open); }
  });
}

function chip(t, editable) {
  if (!t) return '';
  const can = editable(t);
  return html`<div class="wl-task${can ? '' : ' ro'}" ${can ? raw(`data-drag="${t.id}"`) : ''} data-open="${t.id}" tabindex="0" aria-describedby="wl-help"
      aria-label="${t.title}${t.effort != null ? `, ${effortLabel(t.effort)}` : ''}${t.due_date ? `, due ${fmtDay(t.due_date, { month: 'short', day: 'numeric' })}` : ''}">
    <span class="wl-t">${t.title}</span><span class="wl-meta">${t.effort != null ? html`<span class="effort">${effortLabel(t.effort).split(' · ')[0]}</span>` : ''}<span>${fmtDay(t.due_date, { month: 'short', day: 'numeric' })}</span></span>
    ${can ? html`<span class="menu"><button type="button" class="icon-btn xs" data-move="${t.id}" aria-label="Move “${t.title}” to someone else" aria-haspopup="true" aria-expanded="false">${icon('more', 14)}</button></span>` : ''}
  </div>`;
}

async function move(main, q, id, from, to) {
  const t = data.tasks.find((x) => x.id === id);
  const [fe, fw] = from.split('|');
  const [te, tw] = to.split('|');
  const patch = moveTo(t, { assignee: te, fromWeek: Number(fw), toWeek: Number(tw) });
  if (!Object.keys(patch).length) { draw(main, q); return; }
  try {
    const r = await api(`tasks/${id}`, { method: 'PATCH', body: patch });
    changed('task', r.task);
    announce(`Moved to ${nameOf(te)}.`);
    toast(`“${t.title}” → ${nameOf(te)}${patch.due_date ? `, due ${fmtDay(patch.due_date, { month: 'short', day: 'numeric' })}` : ''}.`, {
      action: { label: 'Undo', run: async () => { await api(`tasks/${id}`, { method: 'PATCH', body: { assignee: fe, ...(patch.due_date ? { due_date: t.due_date } : {}) } }); await renderWorkload(main, ctxRef); } },
    });
  } catch (e) { toast(e.message, { error: true }); }
  await renderWorkload(main, ctxRef);
  const again = main.querySelector(`[data-drag="${CSS.escape(id)}"]`);
  if (again) again.focus();
  void fe;
}

/** The keyboard- and touch-friendly alternative to dragging: "Move to" the people shown, or anyone in the directory. */
function moveMenu(main, q, btn) {
  const id = btn.dataset.move;
  const t = data.tasks.find((x) => x.id === id);
  const fromEmail = t.assignee;
  const week = data.rows.find((r) => r.email === fromEmail).weeks.findIndex((w) => w.tasks.includes(id));
  // Only people who can see the task's project (a private project lists them; the Worker would refuse anyone else).
  const proj = data.projects.find((p) => p.id === t.project_id);
  const canTake = (email) => !proj || !proj.only || proj.only.includes(email);
  const others = data.rows.filter((r) => r.email !== fromEmail && canTake(r.email)).map((r) => ({ r, room: r.capacity - r.weeks[week].points })).sort((a, b) => b.room - a.room).slice(0, 8);
  popMenu(btn, [
    ...others.map(({ r, room }) => ({ label: `${nameOf(r.email)} (${room > 0 ? `${room} free` : room === 0 ? 'full' : `over by ${-room}`})`, run: () => move(main, q, id, `${fromEmail}|${week}`, `${r.email}|${week}`) })),
    { label: 'Someone else…', run: () => {
      const { el, close } = dialog({ title: `Give “${t.title}” to`, body: html`<form><div class="field"><label for="wm-who">Person</label><input id="wm-who" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" /></div><div class="dlg-foot"><button class="btn primary">Move</button></div></form>` });
      const go = (email) => { close(); move(main, q, id, `${fromEmail}|${week}`, `${email}|${week}`); };
      el.addEventListener('people:select', (e) => { if (e.detail && e.detail.email) { if (e.detail.name) state.names.set(e.detail.email, e.detail.name); go(e.detail.email); } });
      el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const v = el.querySelector('#wm-who').value.trim().toLowerCase(); if (v.includes('@')) go(v); });
    } },
  ]);
}

function capacityDialog(main, q) {
  const { el, close } = dialog({ title: 'Weekly capacity', body: html`<form data-def><div class="field"><label for="cap-def">Everyone (points a week)</label><input id="cap-def" class="input" type="number" min="1" max="200" value="${data.capacity.default}" required /></div>
    <p class="hint">Effort points: S 1 · M 3 · L 5 · XL 8. A task with no effort counts as 1.</p><div class="row-end"><button class="btn sm primary">Save</button></div></form>
    <form data-one><div class="row2"><div class="field"><label for="cap-who">One person</label><input id="cap-who" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" required /></div>
    <div class="field"><label for="cap-n">Points a week</label><input id="cap-n" class="input" type="number" min="1" max="200" required /></div></div><div class="row-end"><button class="btn sm primary">Save</button></div></form>` });
  const save = async (body) => { try { await api('workload/capacity', { method: 'PUT', body: { workspace: state.wsId, ...body } }); close(); toast('Capacity saved.'); await renderWorkload(main, ctxRef); } catch (e) { toast(e.message, { error: true }); } };
  el.querySelector('[data-def]').addEventListener('submit', (e) => { e.preventDefault(); save({ points: Number(el.querySelector('#cap-def').value) }); });
  el.querySelector('[data-one]').addEventListener('submit', (e) => { e.preventDefault(); save({ email: el.querySelector('#cap-who').value.trim().toLowerCase(), points: Number(el.querySelector('#cap-n').value) }); });
  void q;
}

export function destroyWorkload() { if (dnd) { dnd.destroy(); dnd = null; } }
