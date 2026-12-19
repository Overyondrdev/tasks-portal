// A workspace: its projects (with progress), its templates, its members and roles, and its trash. Also the New
// project, New template and New workspace dialogs.
import { api, askText, avatar, changed, confirmDialog, dialog, fmtAgo, html, icon, nameOf, raw, render, state, toast, today } from './core.js';
import { projectDot } from './taskui.js';

const ROLE = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };

export async function renderWorkspace(main, id, tab, { go }) {
  const w = await api(`workspaces/${id}`);
  state.ws = w;
  for (const m of w.members) if (m.name) state.names.set(m.email, m.name);
  const tabs = [['', 'Projects'], ['templates', 'Templates'], ['members', 'Members'], ['trash', 'Trash']];
  render(main, html`<header class="page-head"><p class="eyebrow">Workspace</p><div class="ph-row"><h1 id="page-title" tabindex="-1">${w.workspace.name}</h1>
    <div class="ph-actions">${w.can_manage ? html`<button type="button" class="btn" data-rename>Rename</button>` : ''}${w.can_create ? html`<button type="button" class="btn primary" data-new-project>${icon('plus')}<span>New project</span></button>` : ''}</div></div>
    <nav class="tabs" aria-label="Workspace">${tabs.map(([k, l]) => html`<a class="tab" href="/w/${id}${k ? `/${k}` : ''}" data-link ${tab === k ? raw('aria-current="page"') : ''}>${l}</a>`)}</nav></header>
  <div data-body></div>`);
  const body = main.querySelector('[data-body]');
  if (tab === 'templates') await templatesTab(body, w, go);
  else if (tab === 'members') members(body, w, go);
  else if (tab === 'trash') await trash(body, w);
  else projects(body, w, go);
  const rn = main.querySelector('[data-rename]');
  if (rn) rn.addEventListener('click', async () => {
    const name = await askText({ title: 'Rename workspace', label: 'Name', value: w.workspace.name, max: 80 });
    if (!name) return;
    await api(`workspaces/${id}`, { method: 'PATCH', body: { name } });
    changed('workspace');
    go(location.pathname, { replace: true });
  });
  // [data-new-project] is handled once for the whole app (app.js); a second listener here opened two dialogs.
}

function projects(body, w, go) {
  const active = w.projects.filter((p) => !p.archived_at);
  const archived = w.projects.filter((p) => p.archived_at);
  const card = (p) => {
    const s = p.stats;
    const pct = s.total ? Math.round((100 * s.done) / s.total) : 0;
    return html`<li class="pcard pc-${p.color}" data-card><a href="/p/${p.id}" data-link class="pcard-link">
      <span class="pcard-top">${projectDot(p.color)}<span class="pcard-name">${p.name}</span>${p.privacy === 'private' ? html`<span class="sr">, private</span>${icon('lock', 14)}` : ''}</span>
      <span class="pcard-desc">${String(p.description || '').split('\n')[0].slice(0, 160) || ' '}</span>
      <span class="progress" aria-hidden="true"><span class="bar" data-w="${pct}%"></span></span>
      <span class="pcard-foot"><span>${s.total ? `${s.done} of ${s.total} done` : 'No tasks yet'}</span>${s.overdue ? html`<span class="overdue">${s.overdue} overdue</span>` : ''}</span></a></li>`;
  };
  render(body, html`${active.length ? html`<ul class="pgrid">${active.map(card)}</ul>` : html`<div class="empty teach"><h2>No projects yet</h2>
      <p>A project holds the tasks for one piece of work: a campaign, an event, a content calendar. Start from a template to get the usual steps and dates.</p>
      ${w.can_create ? html`<button type="button" class="btn primary" data-new>${icon('plus')}<span>New project</span></button>` : ''}</div>`}
    ${archived.length ? html`<details class="archived"><summary>Archived projects (${archived.length})</summary><ul class="pgrid">${archived.map(card)}</ul></details>` : ''}`);
  const n = body.querySelector('[data-new]');
  if (n) n.addEventListener('click', () => newProjectDialog(go));
}

function members(body, w, go) {
  // Only owners (of this workspace, or of the app) make or unmake owners (the Worker refuses anyone else): admins see
  // owners as a plain role and get no Owner choice, instead of a choice that fails.
  const ownerPower = w.role === 'owner' || state.me.app_role === 'owner';
  const editable = (m) => w.can_manage && m.email !== state.me.email && (ownerPower || m.role !== 'owner');
  const roles = Object.entries(ROLE).filter(([r]) => ownerPower || r !== 'owner');
  render(body, html`<p class="hint">Members see every project except private ones. Guests see only the projects they’re added to. Owners and admins manage members.</p>
  <ul class="people-list wide">${w.members.map((m) => html`<li>${avatar(m.email)}<span class="pl-name"><b>${nameOf(m.email)}</b><small>${m.email}</small></span>
    ${editable(m) ? html`<label class="sr" for="wr-${m.email}">Role for ${nameOf(m.email)}</label><select id="wr-${m.email}" class="input sel sm" data-role="${m.email}">
      ${roles.map(([r, l]) => html`<option value="${r}" ${m.role === r ? raw('selected') : ''}>${l}</option>`)}<option value="">Remove</option></select>` : html`<span class="role-pill">${ROLE[m.role]}${m.email === state.me.email ? ' (you)' : ''}</span>`}</li>`)}</ul>
  ${w.can_manage ? html`<form class="add-person" data-add><div class="field grow"><label for="wm-email">Add someone</label><input id="wm-email" class="input" type="email" data-people placeholder="Type a name" autocomplete="off" required /></div>
    <div class="field"><label for="wm-role">Role</label><select id="wm-role" class="input sel"><option value="member">Member</option><option value="guest">Guest</option><option value="admin">Admin</option>${w.role === 'owner' || state.me.app_role === 'owner' ? html`<option value="owner">Owner</option>` : ''}</select></div>
    <button class="btn primary">Add</button></form>` : ''}`);
  let picked = null;
  body.addEventListener('people:select', (e) => { picked = e.detail && e.detail.name; });
  body.addEventListener('change', async (e) => {
    const email = e.target.dataset.role;
    if (!email) return;
    const role = e.target.value || null;
    if (!role && !(await confirmDialog({ title: `Remove ${nameOf(email)}?`, text: 'They lose access to this workspace’s projects. Their tasks stay.', yes: 'Remove', danger: true }))) { go(location.pathname, { replace: true }); return; }
    try { await api(`workspaces/${w.workspace.id}/members`, { method: 'PUT', body: { email, role } }); toast('Saved.'); } catch (err) { toast(err.message, { error: true }); }
    go(location.pathname, { replace: true });
  });
  const form = body.querySelector('[data-add]');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = body.querySelector('#wm-email').value.trim().toLowerCase();
    try {
      await api(`workspaces/${w.workspace.id}/members`, { method: 'PUT', body: { email, role: body.querySelector('#wm-role').value, name: picked } });
      if (picked) state.names.set(email, picked);
      toast(`${nameOf(email)} added.`);
      go(location.pathname, { replace: true });
    } catch (err) { toast(err.message, { error: true }); }
  });
}

async function trash(body, w) {
  const t = await api(`workspaces/${w.workspace.id}/trash`);
  render(body, html`<p class="hint">Nothing is deleted for good. Restore anything here.</p>
  ${t.projects.length ? html`<h2 class="group-h">Projects</h2><ul class="trash-list">${t.projects.map((p) => html`<li><span><b>${p.name}</b><small>Trashed ${fmtAgo(p.trashed_at)} by ${nameOf(p.trashed_by)}</small></span><button type="button" class="btn sm" data-restore-p="${p.id}">Restore</button></li>`)}</ul>` : ''}
  ${t.tasks.length ? html`<h2 class="group-h">Tasks</h2><ul class="trash-list">${t.tasks.map((x) => html`<li><span><b>${x.title}</b><small>${x.project_name} · trashed ${fmtAgo(x.trashed_at)} by ${nameOf(x.trashed_by)}</small></span><button type="button" class="btn sm" data-restore-t="${x.id}">Restore</button></li>`)}</ul>` : ''}
  ${!t.projects.length && !t.tasks.length ? html`<div class="empty"><h2>The trash is empty</h2><p>Tasks and projects you move to the trash wait here.</p></div>` : ''}`);
  body.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-restore-p]');
    const x = e.target.closest('[data-restore-t]');
    if (!p && !x) return;
    try {
      if (p) { await api(`projects/${p.dataset.restoreP}/restore`, { method: 'POST' }); changed('workspace'); }
      else await api(`tasks/${x.dataset.restoreT}/restore`, { method: 'POST' });
      (p || x).closest('li').remove();
      toast('Restored.');
    } catch (err) { toast(err.message, { error: true }); }
  });
}

// ---------------------------------------------------------------- templates (owner, 19 Dec 2026)
// Customizable project templates for marketing and product: built-in best-practice timelines, and the workspace's own.
// A template is a project you open and edit like any other (stages, steps, timing on the Timeline, "waits for" links);
// "Customize" makes your own copy of a built-in one. Using a template lays its steps out from a start date, or back
// from a launch date, and opens the new project on the Timeline for the project manager to adjust.

const KIND_LABEL = { marketing: 'Marketing', product: 'Product', other: 'Other' };
const weeks = (days) => (days >= 10 ? `about ${Math.round(days / 7)} weeks` : `${days} days`);

/** A small timeline of a template's steps (CSS grid rows; sizes through data-l / data-w, no inline styles). */
function preview(t, rows = 10) {
  if (!t || !t.steps || !t.steps.length) return html`<p class="hint">No timed steps: tasks get dates as you add them.</p>`;
  const span = Math.max(1, t.span);
  const steps = t.steps.slice(0, rows);
  return html`<div class="tpl-prev" aria-hidden="true">${steps.map((x) => html`<div class="tpl-prev-row"><span class="tpl-prev-name">${x.title}</span><span class="tpl-prev-track"><span class="tpl-prev-bar" data-l="${(100 * x.s) / (span + 1)}%" data-w="${Math.max(2, (100 * (x.d - x.s + 1)) / (span + 1))}%"></span></span></div>`)}
    ${t.steps.length > rows ? html`<p class="hint">and ${t.steps.length - rows} more steps</p>` : ''}</div>
    <p class="sr">${t.steps.length} steps over ${weeks(span)}.</p>`;
}

async function templatesTab(body, w, go) {
  const { templates } = await api(`templates?workspace=${w.workspace.id}`);
  const groups = ['marketing', 'product', 'other'].map((k) => ({ k, items: templates.filter((t) => (t.kind || 'other') === k) })).filter((g) => g.items.length);
  const card = (t) => html`<li class="tcard" data-tpl="${t.id}">
    <div class="tcard-top"><b class="tcard-name">${t.name}</b><span class="badge ${t.built_in ? '' : 'ours'}">${t.built_in ? 'Built in' : 'Ours'}</span></div>
    <p class="tcard-about">${t.about || ''}</p>
    <p class="hint">${t.tasks} steps${t.span ? ` · ${weeks(t.span)}` : ''} · ${t.sections.join(' → ')}</p>
    ${preview(t, 6)}
    <div class="tcard-actions">
      ${w.can_create ? html`<button type="button" class="btn sm primary" data-use="${t.id}">Use</button>` : ''}
      ${t.built_in && w.can_create ? html`<button type="button" class="btn sm" data-customize="${t.id}">Customize</button>` : ''}
      ${!t.built_in && t.can_edit ? html`<a class="btn sm" href="/p/${t.id}" data-link>Edit</a>` : ''}
      ${!t.built_in && w.can_create ? html`<button type="button" class="btn sm" data-customize="${t.id}">Copy</button>` : ''}
      ${!t.built_in && t.can_manage ? html`<button type="button" class="btn sm ghost" data-archive-tpl="${t.id}">Archive</button>` : ''}
    </div></li>`;
  render(body, html`<div class="tpl-head"><p class="hint">Start projects from a proven plan. Every template lays out the steps on a timeline, with what waits for what; “Customize” makes your own version to edit, and anyone can use it.</p>
    ${w.can_create ? html`<button type="button" class="btn primary" data-new-tpl>${icon('plus')}<span>New template</span></button>` : ''}</div>
    ${groups.map((g) => html`<section class="tpl-group" aria-labelledby="tg-${g.k}"><h2 id="tg-${g.k}" class="tpl-gh">${KIND_LABEL[g.k]}</h2><ul class="tgrid">${g.items.map(card)}</ul></section>`)}`);
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.use) newProjectDialog(go, { template: b.dataset.use });
      else if (b.dataset.customize) {
        const src = templates.find((t) => t.id === b.dataset.customize);
        const name = await askText({ title: src.built_in ? 'Customize this template' : 'Copy this template', label: 'Name of your version', value: `${src.name} (our version)`, yes: 'Make my version' });
        if (!name) return;
        const r = await api('templates', { method: 'POST', body: { workspace_id: w.workspace.id, from: src.id, name, kind: src.kind } });
        toast('Your version is ready. Edit its steps, then drag them into place on the Timeline.');
        go(`/p/${r.id}/timeline`);
      } else if (b.dataset.archiveTpl) {
        if (!(await confirmDialog({ title: 'Archive this template?', text: 'It leaves the template list. Projects made from it stay as they are.', yes: 'Archive' }))) return;
        await api(`projects/${b.dataset.archiveTpl}/archive`, { method: 'POST' });
        toast('Template archived.');
        go(location.pathname, { replace: true });
      } else if (b.matches('[data-new-tpl]')) newTemplateDialog(go, templates, w.workspace.id);
    } catch (err) { toast(err.message, { error: true }); }
  });
}

/** New template: a name, its kind, and blank or a copy of another template. Opens it to edit. */
function newTemplateDialog(go, templates, wsId) {
  const { el, close } = dialog({ title: 'New template', body: html`<form>
    <div class="field"><label for="nt-name">Name</label><input id="nt-name" class="input" name="name" required maxlength="120" placeholder="e.g. Regional event" autofocus /></div>
    <div class="row2"><div class="field"><label for="nt-kind">Kind</label><select id="nt-kind" class="input sel" name="kind">${Object.entries(KIND_LABEL).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></div>
    <div class="field"><label for="nt-from">Start from</label><select id="nt-from" class="input sel" name="from"><option value="">Blank: four stages, no steps</option>${templates.map((t) => html`<option value="${t.id}">${t.name}${t.built_in ? '' : ' (ours)'}</option>`)}</select></div></div>
    <p class="hint">You’ll edit it like a project: add stages and steps, set how long each takes and what waits for what, and drag them into place on the Timeline.</p>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Create and edit</button></div></form>` });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await api('templates', { method: 'POST', body: { workspace_id: wsId, name: fd.get('name'), kind: fd.get('kind'), from: fd.get('from') || null } });
      close();
      go(`/p/${r.id}/timeline`);
    } catch (err) { toast(err.message, { error: true }); }
  });
}

/**
 * New project: name, a template (by kind) or blank, and when: forward from a start date or back from a launch date.
 * A timed template opens on the Timeline, where the project manager drags the steps into place.
 */
export async function newProjectDialog(go, { template = '' } = {}) {
  const wsId = state.wsId;
  if (!wsId) { newWorkspaceDialog(go); return; }
  const { templates } = await api(`templates?workspace=${wsId}`);
  const pre = templates.find((t) => t.id === template) || null;
  let kind = pre ? (pre.kind || 'other') : 'marketing';
  const kinds = ['marketing', 'product', 'other'].filter((k) => templates.some((t) => (t.kind || 'other') === k));
  const { el, close } = dialog({ title: 'New project', wide: true, body: html`<form data-f>
    <div class="field"><label for="np-name">Name</label><input id="np-name" class="input" name="name" required maxlength="120" placeholder="e.g. Back-to-school campaign" autofocus /></div>
    <fieldset class="tpl-pick"><legend class="label">Start from</legend>
      <div class="seg tpl-kinds" role="group" aria-label="Kind of template">${kinds.map((k) => html`<button type="button" class="seg-btn" data-kind="${k}" aria-pressed="${k === kind ? 'true' : 'false'}">${KIND_LABEL[k]}</button>`)}<button type="button" class="seg-btn" data-kind="blank" aria-pressed="false">Blank</button></div>
      <div class="tpl-cols"><div class="tpl-list" data-tpl-list></div><div class="tpl-preview" data-tpl-preview aria-live="polite"></div></div>
    </fieldset>
    <div class="field" data-when><span class="label">When</span>
      <div class="when-row"><label class="check"><input type="radio" name="plan" value="start" checked /> Start on</label><label class="sr" for="np-start">Start date</label><input id="np-start" class="input" type="date" name="start_date" value="${today()}" /></div>
      <div class="when-row" data-end-row><label class="check"><input type="radio" name="plan" value="end" /> Launch by</label><label class="sr" for="np-end">Launch date</label><input id="np-end" class="input" type="date" name="end_date" /></div>
      <p class="hint" data-when-hint>Steps get their dates from here. Afterwards, drag them on the Timeline to fit this project; what waits for a step moves with it.</p></div>
    <div class="row2"><div class="field"><label for="np-color">Colour</label><select id="np-color" class="input sel" name="color">${['forest', 'moss', 'sky', 'plum', 'clay', 'sun', 'stone', 'lichen'].map((c) => html`<option value="${c}">${c[0].toUpperCase() + c.slice(1)}</option>`)}</select></div>
    <div class="field"><span class="label">Who can see it</span><label class="check"><input type="checkbox" name="private" /> Private: only people I add</label></div></div>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Create project</button></div></form>` });
  let chosen = pre ? pre.id : '';
  const list = el.querySelector('[data-tpl-list]');
  const prev = el.querySelector('[data-tpl-preview]');
  const drawList = () => {
    const items = kind === 'blank' ? [] : templates.filter((t) => (t.kind || 'other') === kind);
    if (kind === 'blank') chosen = '';
    else if (!items.some((t) => t.id === chosen)) chosen = items[0] ? items[0].id : '';
    render(list, kind === 'blank' ? html`<p class="hint">Columns To do, Doing, Review, Done. Add your own stages and tasks.</p>`
      : html`${items.map((t) => html`<label class="tpl"><input type="radio" name="template" value="${t.id}" ${t.id === chosen ? raw('checked') : ''} /><span><b>${t.name}</b><small>${t.built_in ? '' : 'Ours · '}${t.tasks} steps${t.span ? ` · ${weeks(t.span)}` : ''}</small></span></label>`)}`);
    drawPreview();
  };
  const drawPreview = () => {
    const t = templates.find((x) => x.id === chosen);
    render(prev, t ? html`<p class="tpl-prev-title"><b>${t.name}</b></p><p class="hint">${t.about || ''}</p>${preview(t, 12)}` : html``);
    el.querySelector('[data-end-row]').hidden = !t || !t.span;
    if (!t || !t.span) el.querySelector('input[name="plan"][value="start"]').checked = true;
  };
  el.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
    kind = b.dataset.kind;
    el.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    drawList();
  }));
  list.addEventListener('change', (e) => { if (e.target.name === 'template') { chosen = e.target.value; drawPreview(); } });
  el.querySelector('#np-end').addEventListener('input', () => { el.querySelector('input[name="plan"][value="end"]').checked = true; });
  drawList();
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('.btn.primary');
    const plan = chosen && fd.get('plan') === 'end' ? 'end' : 'start';
    if (plan === 'end' && !fd.get('end_date')) { toast('Pick the launch date.', { error: true }); return; }
    btn.disabled = true;
    try {
      const r = await api('projects', { method: 'POST', body: { workspace_id: wsId, name: fd.get('name'), template: chosen || null, plan, start_date: fd.get('start_date') || null, end_date: fd.get('end_date') || null, color: fd.get('color'), privacy: fd.get('private') ? 'private' : 'workspace' } });
      close();
      changed('workspace');
      go(`/p/${r.id}`);
      toast(chosen ? 'Project created from the template. Drag the steps on the Timeline to fit this project.' : 'Project created.');
    } catch (err) { toast(err.message, { error: true }); btn.disabled = false; }
  });
}

export function newWorkspaceDialog(go) {
  const { el, close } = dialog({ title: 'New workspace', body: html`<form><p>A workspace is where a team keeps its projects. You’ll be its owner and can add colleagues.</p>
    <div class="field"><label for="nw-name">Name</label><input id="nw-name" class="input" name="name" required maxlength="80" value="${state.me.workspaces.length ? '' : 'Marketing'}" /></div>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Create</button></div></form>` });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const w = await api('workspaces', { method: 'POST', body: { name: el.querySelector('#nw-name').value } });
      close();
      state.wsId = w.id;
      changed('workspace-new', w);
      go(`/w/${w.id}`);
    } catch (err) { toast(err.message, { error: true }); }
  });
}
