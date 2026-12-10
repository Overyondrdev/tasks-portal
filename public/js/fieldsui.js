// Custom fields (project menu → Custom fields, project admins): add a field (text, number, date, pick one, pick
// several, person), rename it, change its choices, move it, archive it. Fields show as columns in List, in the task
// panel, as filters under "More", and go with the project when it is saved as a template.
import { api, confirmDialog, dialog, html, icon, raw, render, toast } from './core.js';
import { P, loadProject } from './project.js';
import { FIELD_TYPE_LABEL, FIELD_TYPES } from './fields.js';
import { rankBetween } from './rank.js';

export function fieldsDialog() {
  const { el } = dialog({ title: 'Custom fields', wide: true, body: html`<div data-fields></div>` });
  const host = el.querySelector('[data-fields]');
  const draw = () => {
    const fields = P.data.fields || [];
    render(host, html`<p class="lede small">Extra details for this project’s tasks. They show as columns in List, in each task, and as filters.</p>
      ${fields.length ? html`<ul class="field-list">${fields.map((f, i) => html`<li><span class="fl-name"><b>${f.name}</b><small>${FIELD_TYPE_LABEL[f.type]}${f.options.length ? `: ${f.options.join(', ')}` : ''}</small></span>
        <span class="fl-act"><button type="button" class="icon-btn sm" data-up="${f.id}" aria-label="Move ${f.name} up" ${i === 0 ? raw('disabled') : ''}>${icon('chevron-left', 14)}</button>
        <button type="button" class="btn sm" data-edit="${f.id}">Edit</button><button type="button" class="btn sm danger" data-archive="${f.id}">Archive</button></span></li>`)}</ul>` : html`<p class="empty-line">No custom fields yet.</p>`}
      <form class="field-add" data-add><h3>Add a field</h3><div class="row2"><div class="field"><label for="cf-name">Name</label><input id="cf-name" class="input" name="name" required maxlength="60" placeholder="e.g. Stage, Budget, Reviewer" /></div>
        <div class="field"><label for="cf-type">Type</label><select id="cf-type" class="input sel" name="type">${FIELD_TYPES.map((t) => html`<option value="${t}">${FIELD_TYPE_LABEL[t]}</option>`)}</select></div></div>
        <div class="field" data-opts hidden><label for="cf-opts">Choices (one per line)</label><textarea id="cf-opts" class="input" name="options" rows="3"></textarea></div>
        <div class="row-end"><button class="btn primary sm">Add field</button></div></form>`);
  };
  const refresh = async () => { await loadProject(P.data.project.id); P.rerender(); draw(); };
  host.addEventListener('change', (e) => { if (e.target.id === 'cf-type') host.querySelector('[data-opts]').hidden = !['select', 'multi'].includes(e.target.value); });
  host.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`projects/${P.data.project.id}/fields`, { method: 'POST', body: { name: fd.get('name'), type: fd.get('type'), options: String(fd.get('options') || '').split('\n').map((x) => x.trim()).filter(Boolean) } });
      toast('Field added.');
      await refresh();
      host.querySelector('#cf-name').focus();
    } catch (err) { toast(err.message, { error: true }); }
  });
  host.addEventListener('click', async (e) => {
    const fields = P.data.fields || [];
    const ed = e.target.closest('[data-edit]');
    const ar = e.target.closest('[data-archive]');
    const up = e.target.closest('[data-up]');
    try {
      if (ed) {
        const f = fields.find((x) => x.id === ed.dataset.edit);
        const d = dialog({ title: `Edit “${f.name}”`, body: html`<form><div class="field"><label for="ef-name">Name</label><input id="ef-name" class="input" value="${f.name}" maxlength="60" required /></div>
          ${f.options.length ? html`<div class="field"><label for="ef-opts">Choices (one per line)</label><textarea id="ef-opts" class="input" rows="4">${f.options.join('\n')}</textarea><p class="hint">A choice that tasks still use can’t be removed.</p></div>` : ''}
          <div class="dlg-foot"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">Save</button></div></form>` });
        d.el.querySelector('[data-no]').addEventListener('click', d.close);
        d.el.querySelector('form').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const body = { name: d.el.querySelector('#ef-name').value };
          const o = d.el.querySelector('#ef-opts');
          if (o) body.options = o.value.split('\n').map((x) => x.trim()).filter(Boolean);
          try { await api(`fields/${f.id}`, { method: 'PATCH', body }); d.close(); toast('Saved.'); await refresh(); } catch (err) { toast(err.message, { error: true }); }
        });
      }
      if (ar) {
        const f = fields.find((x) => x.id === ar.dataset.archive);
        if (await confirmDialog({ title: `Archive “${f.name}”?`, text: 'It disappears from tasks, List and filters. Its values are kept.', yes: 'Archive' })) {
          await api(`fields/${f.id}`, { method: 'PATCH', body: { archive: true } });
          toast('Field archived.');
          await refresh();
        }
      }
      if (up) {
        const i = fields.findIndex((x) => x.id === up.dataset.up);
        if (i > 0) { await api(`fields/${fields[i].id}`, { method: 'PATCH', body: { rank: rankBetween(i > 1 ? fields[i - 2].rank : null, fields[i - 1].rank) } }); await refresh(); }
      }
    } catch (err) { toast(err.message, { error: true }); }
  });
  draw();
}
