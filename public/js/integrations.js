// Integrations in the app (src/integrations/; README "Integrations"):
//   - Settings → Integrations (app owners and admins): where approved Marketing Requests land (workspace, template per
//     request type).
//   - "Brief from Marketing Requests" at the top of a project that came from a request: the brief and its files, read only.
//   - "Asset Library" on a task: linked assets with thumbnail, version, review state and comment count, "Review in Asset
//     Library", and "Link an asset" (paste a link, or pick from recent assets you can see there). Opening the task
//     reads the review state as you; a new result moves the task (Approved → Done, Changes requested → Doing).
import { $, $$, api, html, icon, raw, render, state, toast } from './core.js';

const REVIEW_TONE = { approved: 'ok', changes_requested: 'warn', in_review: 'info' };

// ---------------------------------------------------------------- task panel: Asset Library

const cache = new Map(); // task id → { at, data }
const FRESH_MS = 15000;

/** The section's placeholder in the task panel (filled by mountTaskAssets after each draw). */
export const assetsSlot = () => html`<section class="pane-sec int-assets" data-int-assets aria-labelledby="h-assets"></section>`;

function assetRow(a) {
  if (!a.visible) {
    return html`<li class="ia-row ia-hidden"><span class="ia-thumb" aria-hidden="true">${icon('file', 20)}</span>
      <span class="ia-meta"><a href="${a.url}" target="_blank" rel="noopener">${a.title}</a>
      <small>${a.reachable ? 'You can’t see this asset in the Asset Library.' : 'The Asset Library can’t be reached right now.'}</small></span></li>`;
  }
  const r = a.review;
  return html`<li class="ia-row">
    <a class="ia-thumb" href="${a.url}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true">${a.thumb ? html`<img src="${a.thumb}" alt="" decoding="async" />` : icon('file', 20)}</a>
    <span class="ia-meta">
      <a href="${a.url}" target="_blank" rel="noopener" class="ia-title">${a.title}${a.variant ? html` <span class="muted">(${a.variant})</span>` : ''}</a>
      <span class="ia-facts">
        ${a.version ? html`<span>v${a.version.number}${a.version.count > 1 ? html` of ${a.version.count}` : ''}</span>` : ''}
        <span class="ia-chip ${r ? REVIEW_TONE[r.state] || '' : ''}">${r ? r.label : a.published ? 'Published' : 'Draft'}</span>
        ${a.comments ? html`<span>${icon('comment', 12)} ${a.comments.total} ${a.comments.total === 1 ? 'comment' : 'comments'}${a.comments.open ? html` · ${a.comments.open} open` : ''}</span>` : ''}
      </span>
      <a class="btn sm ia-review" href="${a.review_url}" target="_blank" rel="noopener">${icon('link', 14)}<span>Review in Asset Library</span></a>
    </span>
  </li>`;
}

function drawAssets(el, taskId, data, edit) {
  const list = data ? data.assets : null;
  render(el, html`<div class="sec-head"><h3 id="h-assets">Asset Library</h3>
      ${edit ? html`<button type="button" class="chip-btn" data-ia-add aria-expanded="false" aria-controls="ia-form-${taskId}">${icon('plus', 14)}<span>Link an asset</span></button>` : ''}</div>
    <form class="ia-form" id="ia-form-${taskId}" data-ia-form hidden>
      <label for="ia-url-${taskId}" class="small">Paste a link to an asset, or pick one you can see</label>
      <div class="ia-paste"><input id="ia-url-${taskId}" class="input" name="asset" placeholder="https://assets.overyondrdev.com/a/…" autocomplete="off" />
        <button type="submit" class="btn primary sm">Link</button><button type="button" class="btn sm" data-ia-cancel>Cancel</button></div>
      <p class="small muted" data-ia-recent-label>Recent assets</p>
      <ul class="ia-recent" data-ia-recent aria-label="Recent assets you can see"><li class="muted small">Loading…</li></ul>
    </form>
    ${list === null ? html`<p class="muted small">Loading…</p>`
      : list.length ? html`<ul class="ia-list">${list.map((a) => assetRow(a))}</ul>`
      : html`<p class="muted small">${edit ? 'Link an asset to see its review here. When it’s approved in the Asset Library, this task moves to Done.' : 'No linked assets.'}</p>`}`);
}

async function loadRecent(el, q = '') {
  const ul = $('[data-ia-recent]', el);
  try {
    const r = await api(`integrations/assets${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    render(ul, r.assets.length ? r.assets.map((a) => html`<li><button type="button" class="ia-pick" data-ia-pick="${a.id}">
        <span class="ia-thumb sm" aria-hidden="true">${a.thumb ? html`<img src="${a.thumb}" alt="" loading="lazy" />` : icon('file', 16)}</span>
        <span>${a.title}${a.variant ? html` <span class="muted">(${a.variant})</span>` : ''}${a.status && a.status !== 'published' ? html` <span class="ia-chip">${a.status === 'review' ? 'In review' : 'Draft'}</span>` : ''}</span></button></li>`)
      : html`<li class="muted small">${r.reachable ? 'Nothing you can see yet.' : 'The Asset Library can’t be reached right now.'}</li>`);
  } catch (e) { render(ul, html`<li class="muted small">${e.message}</li>`); }
}

/**
 * Fill the task panel's Asset Library section. `d` = GET /api/tasks/:id; `onMoved` refreshes the panel when a review
 * result moved the task. Draws from the last answer at once, then asks again if it is older than 15 seconds.
 */
export function mountTaskAssets(el, d, edit, onMoved) {
  if (!el || !d || !d.task) return;
  const id = d.task.id;
  const hit = cache.get(id);
  const formOpen = el.dataset.formOpen === '1';
  drawAssets(el, id, hit ? hit.data : null, edit);
  if (formOpen) openForm(el);
  el.onclick = async (e) => {
    const b = (s) => e.target.closest(s);
    if (b('[data-ia-add]')) { openForm(el); return; }
    if (b('[data-ia-cancel]')) { closeForm(el); return; }
    const pick = b('[data-ia-pick]');
    if (pick) await linkIt(el, id, pick.dataset.iaPick, onMoved, edit);
  };
  el.onsubmit = async (e) => {
    e.preventDefault();
    const v = $('input[name=asset]', el).value.trim();
    if (v) await linkIt(el, id, v, onMoved, edit);
  };
  el.oninput = (e) => {
    if (e.target.name !== 'asset') return;
    clearTimeout(el._t);
    const v = e.target.value.trim();
    if (!/^https?:/.test(v)) el._t = setTimeout(() => loadRecent(el, v), 250);
  };
  if (!hit || Date.now() - hit.at > FRESH_MS) refreshAssets(el, id, d, edit, onMoved);
}
function openForm(el) {
  const f = $('[data-ia-form]', el);
  if (!f) return;
  const wasHidden = f.hidden;
  f.hidden = false;
  el.dataset.formOpen = '1';
  const btn = $('[data-ia-add]', el);
  if (btn) btn.setAttribute('aria-expanded', 'true');
  if (wasHidden) { $('input[name=asset]', el).focus(); loadRecent(el); }
}
function closeForm(el) {
  el.dataset.formOpen = '';
  const f = $('[data-ia-form]', el);
  if (f) f.hidden = true;
  const btn = $('[data-ia-add]', el);
  if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.focus(); }
}
async function refreshAssets(el, id, d, edit, onMoved) {
  try {
    const data = await api(`tasks/${id}/assets`);
    cache.set(id, { at: Date.now(), data });
    if (!el.isConnected) return;
    const open = el.dataset.formOpen === '1';
    drawAssets(el, id, data, edit);
    if (open) { openForm(el); loadRecent(el); }
    const moved = data.assets.find((a) => a.moved);
    if (moved) {
      toast(moved.moved === 'done' ? `“${moved.title}” was approved in the Asset Library: moved to Done.` : `Changes requested on “${moved.title}”: moved back to Doing.`);
      if (onMoved) onMoved();
    }
  } catch { if (!cache.get(id)) { cache.set(id, { at: Date.now(), data: { assets: [] } }); if (el.isConnected) drawAssets(el, id, { assets: [] }, edit); } }
}
async function linkIt(el, id, asset, onMoved, edit) {
  try {
    const r = await api(`tasks/${id}/assets`, { method: 'POST', body: { asset } });
    toast(`Linked “${r.asset.title}”.`);
    cache.delete(id);
    el.dataset.formOpen = '';
    if (onMoved) onMoved(); else refreshAssets(el, id, { task: { id } }, edit, onMoved);
  } catch (e) { toast(e.message, { error: true }); }
}

/** The activity line for a review result (detail.js ACTIVITY). */
export const reviewActivity = (a) => `review: ${a.detail.label || a.detail.state}${a.detail.version ? ` (${a.detail.version})` : ''} on ${a.detail.asset || 'the asset'}, so it moved the task to ${a.detail.to === 'done' ? 'Done' : 'Doing'}`;

// ---------------------------------------------------------------- project: Brief from Marketing Requests

/** After the project header is drawn: the request's brief and files, folded (read only). */
export async function mountRequestBrief(head, project) {
  if (!head || !project || project.source !== 'requests') return;
  let r;
  try { r = (await api(`integrations/projects/${project.id}/request`)).request; } catch { return; }
  if (!head.isConnected || $('[data-int-brief]', head)) return;
  const box = document.createElement('div');
  box.dataset.intBrief = '1';
  render(box, html`<details class="int-brief">
    <summary>${icon('file', 14)}<span>Brief from Marketing Requests · ${r.ref}${r.type_name ? html` · ${r.type_name}` : ''}</span>${r.state === 'delivered' ? html` <span class="ia-chip ok">Delivered in Marketing Requests</span>` : r.state === 'cancelled' ? html` <span class="ia-chip">Cancelled in Marketing Requests</span>` : ''}</summary>
    <div class="ib-body">
      ${r.brief.length ? html`<dl class="ib-dl">${r.brief.map((l) => html`<div><dt>${l.label}</dt><dd>${l.value}</dd></div>`)}</dl>` : html`<p class="muted small">No brief.</p>`}
      ${r.files.length ? html`<h4>Files</h4><ul class="ib-files">${r.files.map((f) => html`<li><a href="${f.url}" target="_blank" rel="noopener">${icon(f.kind === 'library' ? 'image' : 'paperclip', 14)}<span>${f.name}</span></a>${f.kind === 'library' ? html` <small class="muted">Asset Library</small>` : ''}</li>`)}</ul>` : ''}
      <p class="small">${r.due_date ? html`Needed by <b>${r.due_date}</b> · ` : ''}${r.url ? html`<a href="${r.url}" target="_blank" rel="noopener">Open the request in Marketing Requests</a>` : ''}</p>
      <p class="small muted">Read only: change the brief in Marketing Requests.</p>
    </div></details>`);
  const tabs = $('.tabs', head);
  head.insertBefore(box, tabs || null);
}

// ---------------------------------------------------------------- Settings → Integrations

/** The settings card, for app owners and admins (the API checks it too). */
export async function integrationsCard(el) {
  if (!el || !state.me || !['owner', 'admin'].includes(state.me.app_role)) return;
  let s;
  try { s = await api('integrations/settings'); } catch { return; }
  const draw = () => {
    const r = s.requests;
    const tplOptions = (sel) => html`<option value="">Default (${(s.templates.find((t) => t.id === (r.templates['*'] || r.default_template)) || { name: 'Campaign launch' }).name})</option>
      ${s.templates.map((t) => html`<option value="${t.id}" ${sel === t.id ? raw('selected') : ''}>${t.name}${t.built_in ? '' : ' (saved)'}</option>`)}`;
    render(el, html`<section class="card-sec" aria-labelledby="s-int"><h2 id="s-int">Integrations</h2>
      <h3 class="int-h">Marketing Requests</h3>
      <p class="hint">An approved request becomes a project here, with its brief, files, due date and people. Choose where it lands.</p>
      ${r.types_from === 'seen' ? html`<p class="banner warn" role="status" data-int-unreachable>Couldn’t reach Marketing Requests just now, so the request types below are the ones earlier requests had, and a name may be out of date. <button type="button" class="linkish" data-int-retry>Try again</button></p>` : ''}
      <form class="int-form" data-int-form>
        <div class="field"><label for="int-ws">Workspace</label>
          <select id="int-ws" class="input sel" name="workspace_id"><option value="">Not set: requests wait until you choose</option>
            ${s.workspaces.map((w) => html`<option value="${w.id}" ${r.workspace_id === w.id ? raw('selected') : ''}>${w.name}</option>`)}</select></div>
        ${r.workspace_id ? html`
        <div class="field"><label for="int-tpl-all">Template for every type</label><select id="int-tpl-all" class="input sel" name="tpl:*">
          ${s.templates.map((t) => html`<option value="${t.id}" ${(r.templates['*'] || r.default_template) === t.id ? raw('selected') : ''}>${t.name}${t.built_in ? '' : ' (saved)'}</option>`)}</select></div>
        ${r.types.length ? html`<details class="int-types"><summary>A different template for some request types</summary>
          <div class="int-grid">${r.types.map((t) => html`<div class="field inline"><label for="int-tpl-${t.id}">${t.name}</label>
            <select id="int-tpl-${t.id}" class="input sel sm" name="tpl:${t.id}">${tplOptions(r.templates[t.id] || '')}</select></div>`)}</div></details>`
          : html`<p class="small muted">${r.types_from === 'seen' ? 'Request types show here once Marketing Requests can be reached.' : 'Marketing Requests has no request types yet.'}</p>`}` : ''}
      </form>
      <p class="small muted">${r.linked} ${r.linked === 1 ? 'request has' : 'requests have'} become projects so far.</p></section>`);
  };
  draw();
  el.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-int-retry]')) return;
    try { s = await api('integrations/settings'); draw(); if (s.requests.types_from === 'seen') toast('Still couldn’t reach Marketing Requests. Try again in a minute.', { error: true }); } catch (err) { toast(err.message, { error: true }); }
  });
  el.addEventListener('change', async (e) => {
    const f = $('[data-int-form]', el);
    if (!f || !f.contains(e.target)) return;
    const body = { requests: {} };
    if (e.target.name === 'workspace_id') body.requests.workspace_id = e.target.value;
    else {
      const t = {};
      for (const sel of $$('select[name^="tpl:"]', f)) if (sel.value) t[sel.name.slice(4)] = sel.value;
      body.requests.templates = t;
    }
    try { s = await api('integrations/settings', { method: 'PUT', body }); draw(); toast('Saved.'); } catch (err) { toast(err.message, { error: true }); }
  });
}
