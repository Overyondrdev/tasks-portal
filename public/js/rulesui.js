// The Automations dialog (project menu → Automations): ten presets as plain-language switches, grouped by when they
// run. A preset's few settings show only while it is on. Saved as you go. Project admins change them; everyone else
// sees which are on.
import { api, dialog, html, nameOf, raw, render, state, toast } from './core.js';
import { P } from './project.js';
import { PRESETS, WEEKDAYS } from './rules.js';

const GROUPS = [
  { name: 'When work moves', ids: ['review_assign', 'subtasks_review', 'checklist_review', 'start_doing'] },
  { name: 'Who hears what', ids: ['done_notify', 'unblocked_notify', 'overdue_alert'] },
  { name: 'New tasks', ids: ['section_assignee', 'assign_creator'] },
  { name: 'On a schedule', ids: ['weekly_tasks'] },
];

export async function automationsDialog() {
  const pid = P.data.project.id;
  let data = await api(`projects/${pid}/automations`);
  const { el } = dialog({ title: 'Automations', wide: true, body: html`<div data-rules></div>` });
  const host = el.querySelector('[data-rules]');
  const byId = () => new Map(data.rules.map((r) => [r.id, r]));
  const can = data.can_manage;
  const draw = () => {
    const rules = byId();
    render(host, html`<p class="lede small">${can ? 'Switch on what should happen by itself in this project. Changes made by a rule say so in the task’s history.' : 'What happens by itself in this project. Project admins can change these.'}</p>
    ${GROUPS.map((g) => html`<section class="rule-group" aria-labelledby="rg-${g.ids[0]}"><h3 id="rg-${g.ids[0]}" class="rule-h">${g.name}</h3>
      ${g.ids.map((id) => { const p = PRESETS.find((x) => x.id === id); const r = rules.get(id); return html`<div class="rule${r.enabled ? ' on' : ''}">
        <label class="switch"><input type="checkbox" role="switch" data-rule="${id}" ${r.enabled ? raw('checked') : ''} ${can ? '' : raw('disabled')} aria-describedby="rh-${id}" />
          <span class="switch-ui" aria-hidden="true"></span><span class="rule-label">${p.label}</span></label>
        <p class="hint" id="rh-${id}">${p.help}</p>
        ${r.enabled && p.needs ? config(p, r) : ''}
      </div>`; })}</section>`)}`);
  };
  function config(p, r) {
    const c = r.config || {};
    const dis = can ? '' : raw('disabled');
    if (p.needs === 'approver') return html`<form class="rule-cfg" data-cfg="${p.id}"><div class="field"><label for="cfg-approver">Approver</label>
      <input id="cfg-approver" class="input" type="email" data-people data-k="approver" value="${c.approver || ''}" placeholder="Type a name" autocomplete="off" ${dis} />
      ${c.approver ? html`<p class="hint">Now: ${nameOf(c.approver)}</p>` : ''}</div></form>`;
    if (p.needs === 'followers') return html`<form class="rule-cfg" data-cfg="${p.id}"><label class="check"><input type="checkbox" data-k="followers" ${c.followers ? raw('checked') : ''} ${dis} /> And everyone following the task</label></form>`;
    if (p.needs === 'owner') return html`<form class="rule-cfg" data-cfg="${p.id}"><label class="check"><input type="checkbox" data-k="owner" ${c.owner ? raw('checked') : ''} ${dis} /> And the project owner</label></form>`;
    if (p.needs === 'sections') {
      const rules = c.rules || [];
      return html`<form class="rule-cfg" data-cfg="${p.id}">${P.data.sections.map((s) => { const x = rules.find((y) => y.section_id === s.id); return html`<div class="field inline"><label for="cfg-s-${s.id}">${s.name}</label>
        <input id="cfg-s-${s.id}" class="input" type="email" data-people data-section="${s.id}" value="${x ? x.assignee : ''}" placeholder="No one" autocomplete="off" ${dis} /></div>`; })}
        ${can ? html`<div class="row-end"><button class="btn sm primary">Save</button></div>` : ''}</form>`;
    }
    if (p.needs === 'weekly') {
      const tasks = c.tasks && c.tasks.length ? c.tasks : [{ title: '', assignee: null }];
      return html`<form class="rule-cfg" data-cfg="${p.id}"><div class="field inline"><label for="cfg-wd">Every</label><select id="cfg-wd" class="input sel sm" data-k="weekday" ${dis}>${WEEKDAYS.map((d, i) => html`<option value="${i}" ${(c.weekday ?? 1) === i ? raw('selected') : ''}>${d}</option>`)}</select></div>
        <ol class="weekly">${tasks.map((t, i) => html`<li><label class="sr" for="cfg-wt-${i}">Task ${i + 1}</label><input id="cfg-wt-${i}" class="input" data-wt="${i}" value="${t.title}" placeholder="Task name" maxlength="300" ${dis} />
          <label class="sr" for="cfg-wa-${i}">Assignee for task ${i + 1}</label><input id="cfg-wa-${i}" class="input" type="email" data-people data-wa="${i}" value="${t.assignee || ''}" placeholder="Assignee (optional)" autocomplete="off" ${dis} /></li>`)}</ol>
        ${can ? html`<div class="row-end"><button type="button" class="btn sm" data-add-weekly>Add another</button><button class="btn sm primary">Save</button></div>` : ''}</form>`;
    }
    return '';
  }
  const save = async (id, body, msg = 'Saved.') => {
    try {
      const r = await api(`projects/${pid}/automations/${id}`, { method: 'PUT', body });
      data = { ...data, rules: data.rules.map((x) => (x.id === id ? { ...x, ...r } : x)) };
      toast(msg);
    } catch (e) { toast(e.message, { error: true }); }
    const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.rule : null;
    draw();
    if (focus) { const f = host.querySelector(`[data-rule="${focus}"]`); if (f) f.focus(); }
  };
  const readCfg = (form) => {
    const id = form.dataset.cfg;
    const cfg = { ...(byId().get(id).config || {}) };
    form.querySelectorAll('[data-k]').forEach((i) => { cfg[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.dataset.k === 'weekday' ? Number(i.value) : i.value.trim().toLowerCase() || null; });
    if (id === 'section_assignee') cfg.rules = [...form.querySelectorAll('[data-section]')].map((i) => ({ section_id: i.dataset.section, assignee: i.value.trim().toLowerCase() })).filter((x) => x.assignee);
    if (id === 'weekly_tasks') cfg.tasks = [...form.querySelectorAll('[data-wt]')].map((i) => ({ title: i.value.trim(), assignee: (form.querySelector(`[data-wa="${i.dataset.wt}"]`).value || '').trim().toLowerCase() || null })).filter((x) => x.title);
    return { id, cfg };
  };
  host.addEventListener('change', (e) => {
    const sw = e.target.closest('[data-rule]');
    if (sw) {
      const id = sw.dataset.rule;
      if (id === 'review_assign' && sw.checked && !(byId().get(id).config || {}).approver) {
        // Needs the approver first: show the field, save when one is picked.
        data = { ...data, rules: data.rules.map((x) => (x.id === id ? { ...x, enabled: true, pending: true } : x)) };
        draw();
        host.querySelector('#cfg-approver').focus();
        return;
      }
      save(id, { enabled: sw.checked }, sw.checked ? 'On.' : 'Off.');
      return;
    }
    const form = e.target.closest('[data-cfg]');
    if (form && e.target.dataset.k && e.target.type !== 'email') { const { id, cfg } = readCfg(form); save(id, { config: cfg }); }
  });
  host.addEventListener('people:select', (e) => {
    const form = e.target.closest('[data-cfg]');
    if (!form || !e.detail || !e.detail.email) return;
    if (e.detail.name) state.names.set(e.detail.email, e.detail.name);
    e.target.value = e.detail.email;
    if (form.dataset.cfg === 'review_assign') save('review_assign', { enabled: true, config: { approver: e.detail.email } }, `Approver: ${e.detail.name || e.detail.email}.`);
  });
  host.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target.closest('[data-cfg]');
    if (!form) return;
    const { id, cfg } = readCfg(form);
    save(id, { enabled: true, config: cfg });
  });
  host.addEventListener('click', (e) => {
    if (!e.target.closest('[data-add-weekly]')) return;
    const form = e.target.closest('[data-cfg]');
    const { cfg } = readCfg(form);
    data = { ...data, rules: data.rules.map((x) => (x.id === 'weekly_tasks' ? { ...x, config: { ...cfg, tasks: [...cfg.tasks, { title: '', assignee: null }] } } : x)) };
    draw();
    const inputs = host.querySelectorAll('[data-wt]');
    inputs[inputs.length - 1].focus();
  });
  draw();
}
