// A workspace: its projects (with progress), its members and roles, and its trash. Also the New project and New
// workspace dialogs.
import { api, askText, avatar, changed, confirmDialog, dialog, fmtAgo, html, icon, nameOf, raw, render, state, toast, today } from './core.js';
import { projectDot } from './taskui.js';

const ROLE = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };

export async function renderWorkspace(main, id, tab, { go }) {
  const w = await api(`workspaces/${id}`);
  state.ws = w;
  for (const m of w.members) if (m.name) state.names.set(m.email, m.name);
  const tabs = [['', 'Projects'], ['members', 'Members'], ['trash', 'Trash']];
  render(main, html`<header class="page-head"><p class="eyebrow">Workspace</p><div class="ph-row"><h1 id="page-title" tabindex="-1">${w.workspace.name}</h1>
    <div class="ph-actions">${w.can_manage ? html`<button type="button" class="btn" data-rename>Rename</button>` : ''}${w.can_create ? html`<button type="button" class="btn primary" data-new-project>${icon('plus')}<span>New project</span></button>` : ''}</div></div>
    <nav class="tabs" aria-label="Workspace">${tabs.map(([k, l]) => html`<a class="tab" href="/w/${id}${k ? `/${k}` : ''}" data-link ${tab === k ? raw('aria-current="page"') : ''}>${l}</a>`)}</nav></header>
  <div data-body></div>`);
  const body = main.querySelector('[data-body]');
  if (tab === 'members') members(body, w, go);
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

/** New project: name, a template (or blank), start date, who can see it. */
export async function newProjectDialog(go) {
  const wsId = state.wsId;
  if (!wsId) { newWorkspaceDialog(go); return; }
  const { templates } = await api(`templates?workspace=${wsId}`);
  const { el, close } = dialog({ title: 'New project', wide: true, body: html`<form data-f>
    <div class="field"><label for="np-name">Name</label><input id="np-name" class="input" name="name" required maxlength="120" placeholder="e.g. Back-to-school campaign" autofocus /></div>
    <fieldset class="tpl-pick"><legend class="label">Start from</legend>
      <label class="tpl"><input type="radio" name="template" value="" checked /><span><b>Blank</b><small>Columns To do, Doing, Review, Done.</small></span></label>
      ${templates.map((t) => html`<label class="tpl"><input type="radio" name="template" value="${t.id}" /><span><b>${t.name}</b><small>${t.about || ''}${t.sections ? ` ${t.sections.join(' → ')}.` : ''}</small></span></label>`)}
    </fieldset>
    <div class="row2"><div class="field"><label for="np-start">Start date</label><input id="np-start" class="input" type="date" name="start_date" value="${today()}" /><p class="hint">Template tasks get dates from here.</p></div>
    <div class="field"><label for="np-color">Colour</label><select id="np-color" class="input sel" name="color">${['forest', 'moss', 'sky', 'plum', 'clay', 'sun', 'stone', 'lichen'].map((c) => html`<option value="${c}">${c[0].toUpperCase() + c.slice(1)}</option>`)}</select></div></div>
    <label class="check"><input type="checkbox" name="private" /> Private: only people I add can see it</label>
    <div class="dlg-foot"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Create project</button></div></form>` });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('.btn.primary');
    btn.disabled = true;
    try {
      const r = await api('projects', { method: 'POST', body: { workspace_id: wsId, name: fd.get('name'), template: fd.get('template') || null, start_date: fd.get('start_date') || null, color: fd.get('color'), privacy: fd.get('private') ? 'private' : 'workspace' } });
      close();
      changed('workspace');
      go(`/p/${r.id}`);
      toast('Project created.');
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
