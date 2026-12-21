// Quick add (Q, anywhere) and the command palette (Ctrl/Cmd+K): find a task or project, go anywhere, or create a task
// by typing it ("Book the venue next fri #events !high").
import { $, $$, api, changed, dialog, html, icon, modKey, render, state, toast, today, PRIORITIES, PRIORITY_LABEL } from './core.js';
import { P } from './project.js';
import { dueLabel, parseQuickAdd } from './dates.js';
import { projectDot } from './taskui.js';

/**
 * New task (Q, anywhere): a dialog with every field in view (owner, 21 Dec 2026: "expand so we can see all fields"):
 * the name (typing "fri #events !high" still fills the date, tags and priority), notes, where it goes (My board, just
 * me, by default; or a project) and its column or section, the assignee (projects only), start and due dates, priority
 * and tags.
 */
export function quickAdd({ projectId = null, sectionId = null, title = '', go } = {}) {
  const projects = (state.ws ? state.ws.projects : []).filter((p) => !p.archived_at && !p.is_personal && ['edit', 'manage'].includes(p.level));
  const boardId = state.me && state.me.board_id;
  let assignee = null;
  let assigneeName = null;
  const { el, close } = dialog({ title: 'New task', wide: true, body: html`<form data-qa class="qa-full">
    <div class="field"><label for="qd-title">Task name</label><input id="qd-title" class="input lg" maxlength="300" required autocomplete="off" value="${title}"
      placeholder="e.g. Book the venue next fri #events !high" aria-describedby="qd-preview" /><p id="qd-preview" class="qa-preview" aria-live="polite"></p></div>
    <div class="field"><label for="qd-notes">Notes</label><textarea id="qd-notes" class="input" rows="3" maxlength="10000" placeholder="What’s needed, links, who to ask…"></textarea></div>
    <div class="row2"><div class="field"><label for="qd-project">Where</label><select id="qd-project" class="input sel"><option value="">My board (just me)</option>
      ${projects.map((p) => html`<option value="${p.id}" ${p.id === projectId ? 'selected' : ''}>${p.name}</option>`)}</select></div>
    <div class="field"><label for="qd-section" data-sec-label>Column</label><select id="qd-section" class="input sel"><option value="">First column</option></select></div></div>
    <div class="field" data-assignee-row hidden><label for="qd-assignee">Assignee</label><input id="qd-assignee" class="input" type="email" data-people placeholder="Me (type a name to choose someone else)" autocomplete="off" /></div>
    <div class="row3"><div class="field"><label for="qd-start">Start date</label><input id="qd-start" class="input" type="date" /></div>
      <div class="field"><label for="qd-due">Due date</label><input id="qd-due" class="input" type="date" /></div>
      <div class="field"><label for="qd-priority">Priority</label><select id="qd-priority" class="input sel">${PRIORITIES.map((k) => html`<option value="${k}">${PRIORITY_LABEL[k]}</option>`)}</select></div></div>
    <div class="field"><label for="qd-tags">Tags</label><input id="qd-tags" class="input" maxlength="300" autocomplete="off" placeholder="e.g. social, launch" aria-describedby="qd-tags-help" /><p id="qd-tags-help" class="hint">Separate tags with commas.</p></div>
    <div class="dlg-foot"><span class="hint">${modKey}+Enter to add · ${modKey}+Shift+Enter to add another</span><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary">Add task</button></div></form>` });
  const sel = $('#qd-project', el);
  if (projectId && projects.some((p) => p.id === projectId)) sel.value = projectId;
  const secSel = $('#qd-section', el);
  const secLabel = $('[data-sec-label]', el);
  const who = $('[data-assignee-row]', el);
  const t = $('#qd-title', el);
  const due = $('#qd-due', el);
  const pri = $('#qd-priority', el);
  const tags = $('#qd-tags', el);
  const preview = $('#qd-preview', el);
  let dueTouched = false;
  let priTouched = false;
  const update = () => {
    const q = parseQuickAdd(t.value, today());
    if (!dueTouched) due.value = q.due || '';
    if (!priTouched) pri.value = q.priority || 'none';
    const bits = [q.due && `due ${dueLabel(q.due, today())}`, q.priority && `${q.priority} priority`, ...q.tags.map((x) => `#${x}`)].filter(Boolean);
    preview.textContent = bits.length ? `Understood: ${bits.join(', ')}.` : '';
  };
  // The columns (My board) or sections (a project) of the place chosen; the first one unless the person picks.
  const sectionsCache = new Map();
  const loadSections = async () => {
    const pid = sel.value || boardId;
    const mine = !sel.value;
    secLabel.textContent = mine ? 'Column' : 'Section';
    who.hidden = mine;
    if (!pid) return;
    try {
      if (!sectionsCache.has(pid)) {
        const here = P.data && P.data.project.id === pid ? P.data.sections : (await api(`projects/${pid}`)).sections;
        sectionsCache.set(pid, here.filter((x) => !x.archived_at));
      }
      const secs = sectionsCache.get(pid);
      if ((sel.value || boardId) !== pid) return; // changed again meanwhile
      render(secSel, html`${secs.map((x) => html`<option value="${x.id}">${x.name}</option>`)}`);
      if (sectionId && secs.some((x) => x.id === sectionId)) secSel.value = sectionId;
    } catch { /* keep "First column" */ }
  };
  t.addEventListener('input', update);
  due.addEventListener('input', () => { dueTouched = true; });
  pri.addEventListener('change', () => { priTouched = true; });
  sel.addEventListener('change', loadSections);
  update();
  loadSections();
  el.addEventListener('people:select', (e) => { assignee = e.detail.email; assigneeName = e.detail.name; if (assigneeName) state.names.set(assignee, assigneeName); });
  el.querySelector('[data-cancel]').addEventListener('click', close);
  let again = false;
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); again = e.shiftKey; el.querySelector('form').requestSubmit(); }
    else if (e.key === 'Enter' && e.target === t) { e.preventDefault(); el.querySelector('form').requestSubmit(); }
  });
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = parseQuickAdd(t.value, today());
    if (!q.title) return;
    const pid = sel.value || null;
    const typed = $('#qd-assignee', el).value.trim().toLowerCase();
    const person = pid ? (assignee || (typed.includes('@') ? typed : null)) : null;
    const start = $('#qd-start', el).value || null;
    const extra = tags.value.split(',').map((x) => x.trim().replace(/^#/, '').toLowerCase()).filter(Boolean);
    const body = { title: q.title, description: $('#qd-notes', el).value.trim() || undefined, due_date: due.value || null, start_date: start,
      priority: pri.value !== 'none' ? pri.value : undefined, tags: [...new Set([...q.tags, ...extra])], project_id: pid, section_id: secSel.value || undefined, workspace_id: state.wsId,
      ...(person ? { assignee: person, assignee_name: assigneeName } : { assign_to_me: true }) };
    const btn = el.querySelector('.btn.primary');
    btn.disabled = true;
    try {
      const task = await api('tasks', { method: 'POST', body });
      changed('task-created', task);
      toast(`Added “${task.title}”${task.due_date ? ` for ${dueLabel(task.due_date, today()).toLowerCase()}` : ''}${pid ? '' : ' to your board'}.`, { action: { label: 'Open', run: () => go(`/t/${task.id}`) } });
      if (again) {
        t.value = ''; $('#qd-notes', el).value = ''; due.value = ''; $('#qd-start', el).value = ''; tags.value = ''; pri.value = 'none';
        dueTouched = false; priTouched = false; preview.textContent = ''; btn.disabled = false; again = false; t.focus();
      } else close();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { error: true });
    }
  });
}

/** The command palette: one box to go anywhere, find anything, or create a task. */
export function palette({ go }) {
  const { el, close } = dialog({ title: 'Go to or create', label: 'Command palette', body: html`<div class="pal">
    <label for="pal-q" class="sr">Search tasks and projects, or type a new task</label>
    <div class="search-pill lg">${icon('search', 18)}<input id="pal-q" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" autocomplete="off" placeholder="Search, go to, or type a new task…" /></div>
    <ul id="pal-list" class="pal-list" role="listbox" aria-label="Results"></ul>
    <p class="hint">↑ ↓ to choose · Enter to open · Esc to close</p></div>` });
  el.classList.add('pal-dlg');
  const input = $('#pal-q', el);
  const list = $('#pal-list', el);
  let items = [];
  let active = 0;
  let seq = 0;
  const projects = () => (state.ws ? state.ws.projects : []).filter((p) => !p.archived_at);
  const base = () => [
    { group: 'Go to', label: 'My Tasks', icon: 'home', run: () => go('/my') },
    { group: 'Go to', label: 'My board', icon: 'board', hint: 'G B', run: () => go('/board') },
    { group: 'Go to', label: 'Inbox', icon: 'inbox', run: () => go('/inbox') },
    ...projects().map((p) => ({ group: 'Projects', label: p.name, dot: p.color, run: () => go(`/p/${p.id}`) })),
    { group: 'Do', label: 'New task', icon: 'plus', hint: 'Q', run: () => changed('quick-add') },
    { group: 'Do', label: 'New project', icon: 'board', run: () => changed('new-project') },
    { group: 'Do', label: 'Tasks due this week (all projects)', icon: 'calendar', run: () => go('/tasks?assignee=me&due=week') },
    { group: 'Do', label: 'Overdue tasks', icon: 'alert', run: () => go('/tasks?due=overdue') },
    { group: 'Do', label: 'Your profile and Email settings', icon: 'settings', run: () => go('/profile') },
    { group: 'Do', label: 'Help and keyboard shortcuts', icon: 'help', hint: '?', run: () => go('/help') },
  ];
  const draw = () => {
    render(list, html`${items.map((it, i) => html`${i === 0 || items[i - 1].group !== it.group ? html`<li class="pal-group" role="presentation">${it.group}</li>` : ''}
      <li role="option" id="pal-${i}" class="pal-item" data-i="${i}" aria-selected="${i === active ? 'true' : 'false'}">${it.dot ? projectDot(it.dot) : icon(it.icon || 'dot', 16)}<span class="pal-label">${it.label}</span>${it.sub ? html`<span class="pal-sub">${it.sub}</span>` : ''}${it.hint ? html`<kbd>${it.hint}</kbd>` : ''}</li>`)}
      ${items.length ? '' : html`<li class="pal-empty" role="presentation">No matches.</li>`}`);
    input.setAttribute('aria-activedescendant', items.length ? `pal-${active}` : '');
    const a = list.querySelector('[aria-selected="true"]');
    if (a) a.scrollIntoView({ block: 'nearest' });
  };
  const run = (i) => { const it = items[i]; if (!it) return; close(); it.run(); };
  const search = async () => {
    const q = input.value.trim();
    const my = ++seq;
    const lc = q.toLowerCase();
    const matches = base().filter((it) => !q || it.label.toLowerCase().includes(lc));
    const create = [];
    if (q) {
      const p = parseQuickAdd(q, today());
      create.push({ group: 'Create', label: `New task “${p.title || q}”`, sub: p.due ? `due ${dueLabel(p.due, today())}` : '', icon: 'plus', run: () => changed('quick-add', { title: q }) });
    }
    items = [...matches, ...create];
    active = 0;
    draw();
    if (q.length < 2) return;
    await new Promise((r) => setTimeout(r, 150)); // wait for typing to pause before asking the server
    if (my !== seq) return;
    try {
      const r = await api(`search?q=${encodeURIComponent(q)}`);
      if (my !== seq) return;
      const pname = new Map((r.task_projects || []).map((p) => [p.id, p.is_personal ? 'My board' : p.name]));
      const tasks = r.tasks.slice(0, 8).map((t) => ({ group: 'Tasks', label: t.title, sub: `${pname.get(t.project_id) || ''}${t.completed_at ? ' · done' : ''}`, icon: t.completed_at ? 'check' : 'dot', run: () => go(`/t/${t.id}`) }));
      items = [...matches.filter((m) => m.group !== 'Projects'), ...r.projects.map((p) => ({ group: 'Projects', label: p.name, dot: p.color, sub: p.archived ? 'archived' : '', run: () => go(`/p/${p.id}`) })), ...tasks, ...create];
      draw();
    } catch { /* keep the local results */ }
  };
  input.addEventListener('input', search);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); draw(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); run(active); }
  });
  list.addEventListener('click', (e) => { const o = e.target.closest('[data-i]'); if (o) run(Number(o.dataset.i)); });
  list.addEventListener('mousemove', (e) => { const o = e.target.closest('[data-i]'); if (o && Number(o.dataset.i) !== active) { active = Number(o.dataset.i); $$('[role=option]', list).forEach((x) => x.setAttribute('aria-selected', x === o ? 'true' : 'false')); input.setAttribute('aria-activedescendant', o.id); } });
  search();
  input.focus();
}
