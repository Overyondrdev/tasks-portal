// The content calendar: everything due or going live, across every project you can see. Month, week or list; filter
// by vertical, region, channel and project (in the URL, so a view can be shared); colour by project or by channel.
// A task shows on its go-live date ("Goes live") and on its due date. Drag a chip to another day to move that date
// (keyboard: Space, arrows, Space), where you can edit the task. Point at a task for its summary; click opens it in the
// panel on the right. The colour key stays folded (owner, 19 Dec 2026: labels are too much on screen).
import { $, api, html, icon, optimistic, raw, render, state, toast, today, COLORS, changed } from './core.js';
import { addDays, fromIso } from './dates.js';
import { calendarDays, drawCalendar } from './calendar.js';
import { CHANNEL_LABEL, CHANNELS, REGION_LABEL, REGIONS, VERTICAL_LABEL, VERTICALS } from './fields.js';
import { attachHoverCards } from './hovercard.js';

// One colour per channel, from the project palette (names are always shown too).
const CHANNEL_COLOR = { email: COLORS.sky, social: COLORS.plum, web: COLORS.forest, blog: COLORS.moss, print: COLORS.clay, event: COLORS.sun, pr: COLORS.stone, video: '#5B4BA0', paid: '#A3311F', other: '#6B6F60' };
const pc = (c) => ({ forest: '#1C300B', moss: '#4F6B35', lichen: '#8FB31F', sky: '#2F6F9F', plum: '#7A3E6E', clay: '#A3542B', sun: '#9A7300', stone: '#6B6F60' })[c] || '#4F6B35';

let data = null;
let goFn = () => {};

export async function renderContentCalendar(main, { openTask, go }) {
  goFn = go;
  const sp = new URLSearchParams(location.search);
  const narrow = window.matchMedia('(max-width: 700px)').matches;
  const mode = ['month', 'week', 'list'].includes(sp.get('cal')) ? sp.get('cal') : narrow ? 'list' : 'month';
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('d') || '') ? sp.get('d') : today();
  const f = { vertical: sp.get('vertical') || '', region: sp.get('region') || '', channel: sp.get('channel') || '', project: sp.get('project') || '', colour: sp.get('colour') === 'channel' ? 'channel' : 'project' };
  const { days } = calendarDays(mode === 'week' ? 'week' : 'month', anchor);
  const from = days[0];
  const to = days[days.length - 1];
  if (!data || data.key !== `${state.wsId}|${from}|${to}`) {
    render(main, html`<header class="page-head"><p class="eyebrow">Across projects</p><h1 id="page-title" tabindex="-1">Content calendar</h1></header><div class="skel">${[1, 2, 3].map(() => html`<div class="skel-row tall"></div>`)}</div>`);
    data = { key: `${state.wsId}|${from}|${to}`, ...(await api(`calendar?${new URLSearchParams({ workspace: state.wsId || '', from, to })}`)) };
  }
  draw(main, { mode, anchor, f, openTask });
}

function draw(main, { mode, anchor, f, openTask }) {
  const projects = new Map(data.projects.map((p) => [p.id, p]));
  const link = (patch) => { const s = new URLSearchParams(location.search); for (const [k, v] of Object.entries(patch)) { if (v) s.set(k, v); else s.delete(k); } s.delete('task'); const q = s.toString(); return `/calendar${q ? `?${q}` : ''}`; };
  const keep = (t) => {
    const p = projects.get(t.project_id);
    if (!p) return false;
    if (f.vertical && p.vertical !== f.vertical) return false;
    if (f.region && p.region !== f.region) return false;
    if (f.project && p.id !== f.project) return false;
    if (f.channel && t.channel !== f.channel) return false;
    return true;
  };
  const tasks = data.tasks.filter(keep);
  const items = [];
  for (const t of tasks) {
    const p = projects.get(t.project_id);
    const editable = ['edit', 'manage'].includes(p.level);
    const bg = f.colour === 'channel' ? (t.channel ? CHANNEL_COLOR[t.channel] : '#B8BDAE') : pc(p.color);
    const where = `${p.name}${t.channel ? `, ${CHANNEL_LABEL[t.channel]}` : ''}`;
    if (t.publish_date) items.push({ key: `${t.id}:live`, id: t.id, date: t.publish_date, title: t.title, done: !!t.completed_at, editable, bg, badge: 'Live', cls: 'live', label: `Goes live: ${t.title} (${where})` });
    if (t.due_date && t.due_date !== t.publish_date) items.push({ key: `${t.id}:due`, id: t.id, date: t.due_date, title: t.title, done: !!t.completed_at, editable, bg, label: `Due: ${t.title} (${where})` });
  }
  const sel = (name, label, list, labels) => html`<label class="sr" for="cc-${name}">${label}</label><select id="cc-${name}" name="${name}" class="input sel sm${f[name] ? ' set' : ''}"><option value="">${label}: all</option>${list.map((v) => html`<option value="${v}" ${f[name] === v ? raw('selected') : ''}>${labels[v] || v}</option>`)}</select>`;
  const projLabels = Object.fromEntries(data.projects.map((p) => [p.id, p.name]));
  const legend = f.colour === 'channel'
    ? CHANNELS.filter((c) => tasks.some((t) => t.channel === c)).map((c) => html`<span class="lg"><span class="lg-dot" data-bg="${CHANNEL_COLOR[c]}"></span>${CHANNEL_LABEL[c]}</span>`)
    : data.projects.filter((p) => tasks.some((t) => t.project_id === p.id)).map((p) => html`<span class="lg"><span class="lg-dot" data-bg="${pc(p.color)}"></span>${p.name}</span>`);
  render(main, html`<header class="page-head"><p class="eyebrow">Across projects</p><h1 id="page-title" tabindex="-1">Content calendar</h1>
    <p class="lede">Everything going out, in every project you can see.</p>
    <form class="filterbar" data-ccf aria-label="Filter the calendar">
      ${sel('vertical', 'Vertical', VERTICALS, VERTICAL_LABEL)}${sel('region', 'Region', REGIONS, REGION_LABEL)}${sel('channel', 'Channel', CHANNELS, CHANNEL_LABEL)}${sel('project', 'Project', data.projects.map((p) => p.id), projLabels)}
      <span class="seg" role="group" aria-label="Colour by"><a class="seg-btn" href="${link({ colour: '' })}" data-link ${f.colour === 'project' ? raw('aria-current="true"') : ''}>By project</a><a class="seg-btn" href="${link({ colour: 'channel' })}" data-link ${f.colour === 'channel' ? raw('aria-current="true"') : ''}>By channel</a></span>
      ${f.vertical || f.region || f.channel || f.project ? html`<a class="linkish" href="${link({ vertical: '', region: '', channel: '', project: '' })}" data-link>Clear</a>` : ''}
    </form>
    ${legend.length ? html`<details class="legend-fold"><summary>Colour key <span class="muted">· ${legend.length} ${f.colour === 'channel' ? (legend.length === 1 ? 'channel' : 'channels') : (legend.length === 1 ? 'project' : 'projects')}</span></summary><p class="legend" aria-label="Colours">${legend}</p></details>` : ''}</header>
  <div data-calbody></div>`);
  const body = $('[data-calbody]', main);
  const redraw = () => drawCalendar(body, {
    mode, anchor, link, items, modes: ['month', 'week', 'list'], editable: items.some((i) => i.editable),
    empty: 'Nothing due or going live this month. Add a go-live date and channel to a task to see it here.',
    onDrop: (key, date) => {
      const [id, kind] = key.split(':');
      const t = data.tasks.find((x) => x.id === id);
      const field = kind === 'live' ? 'publish_date' : 'due_date';
      if (!t || !date || t[field] === date) { redraw(); return; }
      const before = t[field];
      optimistic({
        apply: () => { t[field] = date; draw(main, { mode, anchor, f, openTask }); },
        undo: () => { t[field] = before; draw(main, { mode, anchor, f, openTask }); },
        request: async () => {
          const patch = { [field]: date };
          if (field === 'due_date' && t.start_date && before) { const len = (fromIso(before) - fromIso(t.start_date)) / 86400000; patch.start_date = addDays(date, -len); }
          const r = await api(`tasks/${id}`, { method: 'PATCH', body: patch });
          Object.assign(t, r.task);
          changed('task', r.task);
          toast(`${kind === 'live' ? 'Go-live' : 'Due'} date moved.`);
        },
      }).catch(() => {});
    },
  });
  body.addEventListener('cal:redraw', redraw);
  redraw();
  attachHoverCards(body, (id) => {
    const t = data.tasks.find((x) => x.id === id);
    const project = t && projects.get(t.project_id);
    return t ? { task: t, project, live: t.publish_date, channel: t.channel ? CHANNEL_LABEL[t.channel] : '' } : null;
  });
  if (!main.dataset.wired) {
    main.dataset.wired = '1';
    main.addEventListener('click', (e) => {
      const c = e.target.closest('[data-open]');
      if (c && !document.documentElement.classList.contains('dragging')) openTask(c.dataset.open);
    });
    main.addEventListener('keydown', (e) => {
      const c = e.target.closest && e.target.closest('[data-open]');
      if (e.key === 'Enter' && c && e.target === c && !c.classList.contains('lifted')) { e.preventDefault(); openTask(c.dataset.open); }
    });
    main.addEventListener('change', (e) => {
      if (!e.target.closest('[data-ccf]')) return;
      goFn(link({ [e.target.name]: e.target.value }), { replace: true });
    });
  }
  void icon;
}

/** Forget the cached range (after changes elsewhere). */
export function resetContentCalendar() { data = null; }
