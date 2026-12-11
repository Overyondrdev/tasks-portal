// Project status updates (the Updates tab) and the Portfolio (every project's latest status at a glance).
//   Updates: On track / At risk / Off track and a short note, newest first. "Draft from this week" fills the form
//   with a factual summary of the week (src/status.js draftFrom: counts and names from the activity log, nothing
//   invented); the person edits it before posting.
//   Portfolio: one row per project: status, owner, progress, next due date, overdue, last update. Worst first.
import { $, api, avatar, fmtAgo, html, icon, nameOf, raw, render, state, toast, today, learnNames } from './core.js';
import { dueLabel } from './dates.js';
import { P } from './project.js';
import { projectDot } from './taskui.js';
import { VERTICAL_LABEL } from './fields.js';

export const STATUS_WORDS = { on_track: 'On track', at_risk: 'At risk', off_track: 'Off track' };
const ORDER = { off_track: 0, at_risk: 1, on_track: 2 };
export const statusMark = (s) => (s ? html`<span class="ps ps-${s}"><span class="ps-dot" aria-hidden="true"></span>${STATUS_WORDS[s]}</span>` : html`<span class="ps ps-none">No update yet</span>`);

export async function renderUpdates(el) {
  const pid = P.data.project.id;
  render(el, html`<div class="skel">${[1, 2].map(() => html`<div class="skel-row tall"></div>`)}</div>`);
  const r = await api(`projects/${pid}/updates`);
  learnNames(r.names);
  const latest = r.updates[0];
  const stale = !latest || Date.now() - Date.parse(latest.created_at) > 6 * 86400000;
  render(el, html`<div class="updates">
    ${r.can_post ? html`<form class="card-sec su-form" data-su>
      <h2 class="su-h">${stale ? 'Post this week’s update' : 'Post an update'}</h2>
      <fieldset class="su-status"><legend class="sr">Status</legend>${Object.entries(STATUS_WORDS).map(([k, l]) => html`<label class="su-opt ps-${k}"><input type="radio" name="status" value="${k}" required /> <span class="ps-dot" aria-hidden="true"></span>${l}</label>`)}</fieldset>
      <div class="field"><label for="su-note">What’s the news?</label><textarea id="su-note" name="note" class="input" rows="5" maxlength="4000" placeholder="Done this week, what’s next, anything blocked."></textarea>
        <p class="hint" data-drafted hidden>Drafted from this week’s activity. Check it and add what matters before posting.</p></div>
      <div class="row-end"><button type="button" class="btn sm" data-draft>${icon('sparkle', 14)}<span>Draft from this week</span></button><button class="btn sm primary">Post update</button></div>
    </form>` : ''}
    ${r.updates.length ? html`<ol class="su-list">${r.updates.map((u) => html`<li class="su-item card-sec"><div class="su-top">${statusMark(u.status)}<span class="muted small">${avatar(u.created_by, { size: 'xs' })} ${nameOf(u.created_by)} · <time datetime="${u.created_at}">${fmtAgo(u.created_at)}</time>${u.edited_at ? ' (edited)' : ''}</span></div>
      ${u.note ? html`<p class="su-note">${u.note}</p>` : ''}</li>`)}</ol>`
    : html`<div class="empty teach"><h2>No updates yet</h2><p>A short weekly update tells everyone how the project is going. Pick a status, add a line or two, or let “Draft from this week” start it for you.</p></div>`}
  </div>`);
  const count = $('[data-count]');
  if (count) count.textContent = '';
  const form = $('[data-su]', el);
  if (!form) return;
  $('[data-draft]', form).addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const d = await api(`projects/${pid}/updates/draft`, { method: 'POST', body: { today: today() } });
      const note = $('#su-note', form);
      note.value = d.note + (note.value.trim() ? `\n\n${note.value.trim()}` : '');
      const radio = form.querySelector(`input[value="${d.status}"]`);
      if (radio && !form.querySelector('input[name=status]:checked')) radio.checked = true;
      $('[data-drafted]', form).hidden = false;
      note.focus();
    } catch (err) { toast(err.message, { error: true }); }
    b.disabled = false;
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      await api(`projects/${pid}/updates`, { method: 'POST', body: { status: fd.get('status'), note: fd.get('note') } });
      toast('Update posted.');
      await renderUpdates(el);
    } catch (err) { toast(err.message, { error: true }); }
  });
}

export async function renderPortfolio(main) {
  render(main, html`<header class="page-head"><p class="eyebrow">Team</p><h1 id="page-title" tabindex="-1">Portfolio</h1></header><div class="skel">${[1, 2, 3].map(() => html`<div class="skel-row"></div>`)}</div>`);
  if (!state.wsId) { render(main, html`<header class="page-head"><h1 id="page-title" tabindex="-1">Portfolio</h1></header><p class="empty-line">Join a workspace first.</p>`); return; }
  const r = await api(`portfolio?${new URLSearchParams({ workspace: state.wsId, today: today() })}`);
  learnNames(r.names);
  const rows = r.projects.sort((a, b) => (ORDER[a.latest && a.latest.status] ?? 3) - (ORDER[b.latest && b.latest.status] ?? 3) || a.name.localeCompare(b.name));
  const td = today();
  const counts = Object.fromEntries(Object.keys(STATUS_WORDS).map((k) => [k, rows.filter((p) => p.latest && p.latest.status === k).length]));
  render(main, html`<header class="page-head"><p class="eyebrow">Team</p><h1 id="page-title" tabindex="-1">Portfolio</h1>
    <p class="lede">${rows.length} ${rows.length === 1 ? 'project' : 'projects'}: ${Object.entries(counts).filter(([, n]) => n).map(([k, n]) => `${n} ${STATUS_WORDS[k].toLowerCase()}`).join(', ') || 'no status updates yet'}.</p></header>
  ${rows.length ? html`<div class="pf" role="table" aria-label="Projects">
    <div class="pf-head" role="row"><span role="columnheader">Project</span><span role="columnheader">Status</span><span role="columnheader">Owner</span><span role="columnheader">Progress</span><span role="columnheader">Next due</span></div>
    ${rows.map((p) => {
      const pct = p.progress.total ? Math.round((100 * p.progress.done) / p.progress.total) : 0;
      return html`<div class="pf-row" role="row">
        <span role="cell" class="pf-name"><a href="/p/${p.id}/updates" data-link>${projectDot(p.color)}<span>${p.name}</span></a>${p.vertical ? html`<small>${VERTICAL_LABEL[p.vertical]}</small>` : ''}</span>
        <span role="cell" class="pf-status">${statusMark(p.latest && p.latest.status)}${p.latest ? html`<small title="${p.latest.note}">${fmtAgo(p.latest.created_at)}${p.latest.note ? html`: ${p.latest.note.split('\n')[0].slice(0, 90)}` : ''}</small>` : ''}</span>
        <span role="cell" class="pf-owner">${p.owner ? html`${avatar(p.owner, { size: 'sm' })}<span>${nameOf(p.owner)}</span>` : html`<span class="muted">No owner</span>`}</span>
        <span role="cell" class="pf-progress"><span class="progress" aria-hidden="true"><span class="bar" data-w="${pct}%"></span></span><span>${p.progress.total ? `${p.progress.done} of ${p.progress.total} done` : 'No tasks'}</span></span>
        <span role="cell" class="pf-due">${p.next_due ? dueLabel(p.next_due, td) : '—'}${p.overdue ? html`<b class="pf-over">${p.overdue} overdue</b>` : ''}</span>
      </div>`;
    })}</div>` : html`<div class="empty teach"><h2>No projects yet</h2><p>Projects you can see show up here with their latest status.</p></div>`}`);
  void raw;
}
