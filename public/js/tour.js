// The seven-step tour, shown once on a first visit (and from Help or Settings). Each step points at the real control.
// Escape or Skip ends it, and so does a click anywhere else or going to another page: it never blocks the app.
// Focus stays in the step card, and goes back to the page at the end.
import { html, local, modKey, render, state } from './core.js';

const STEPS = [
  { sel: '[data-nav="my"]', title: 'Your day starts here', text: 'My Tasks shows everything assigned to you, in every project: overdue, today, the next 7 days, later.' },
  { sel: '[data-nav="board"]', title: 'Your own board', text: 'My board is just for you: your own to-dos in To do, Doing and Done, apart from any project. Nobody else can see it.' },
  { sel: '[data-quick-add]', title: 'Add a task in a second', text: 'Press Q anywhere. Type it as you’d say it: “Send the deck fri #sales”. The date and tag are picked out for you.' },
  { sel: '[data-nav-projects]', title: 'Projects, your way', text: 'Open a project as a Board, a List, a Calendar or a Timeline. Drag cards to move them; on a phone, press and hold.' },
  { sel: '[data-nav-team]', title: 'The whole team’s work', text: 'Content calendar: everything going out. Workload: who has room this week. Portfolio: how every project is doing.' },
  { sel: '[data-nav="inbox"]', title: 'Only what needs you', text: 'The Inbox collects what’s yours: assigned to you, @mentions, replies, due dates. Email only when you haven’t seen it here.' },
  { sel: '[data-search]', title: 'Find anything', text: `${modKey}+K finds any task or project, and can create a task too. That’s it: you’re ready.` },
];

export const tourKey = () => `tour.done.${state.me.email}`;
export const tourSeen = () => local.get(tourKey(), false);

export function startTour() {
  let i = 0;
  const back = document.activeElement;
  const pop = document.createElement('div');
  pop.className = 'tour';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-modal', 'false');
  pop.setAttribute('aria-labelledby', 'tour-title');
  const ring = document.createElement('div');
  ring.className = 'tour-ring';
  ring.setAttribute('aria-hidden', 'true');
  document.body.append(ring, pop);
  let over = false;
  const end = ({ restoreFocus = true } = {}) => {
    if (over) return;
    over = true;
    local.set(tourKey(), true);
    pop.remove(); ring.remove();
    window.removeEventListener('resize', place);
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('popstate', quiet);
    window.removeEventListener('tasks:navigate', quiet);
    if (restoreFocus && back && document.contains(back)) back.focus();
  };
  // The tour never stands in the way: a click anywhere else, or going to another page, ends it (and it stays done).
  const quiet = () => end({ restoreFocus: false });
  const outside = (e) => { if (!pop.contains(e.target)) quiet(); };
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('popstate', quiet);
  window.addEventListener('tasks:navigate', quiet);
  const visible = (el) => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  function target() {
    // On phones the sidebar is a drawer: point at the Menu button instead.
    return [...document.querySelectorAll(STEPS[i].sel)].find(visible) || [...document.querySelectorAll('[data-menu-btn]')].find(visible) || null;
  }
  function place() {
    const el = target();
    const r = el ? el.getBoundingClientRect() : { left: 16, top: 16, width: 0, height: 0, right: 16, bottom: 16 };
    ring.style.left = `${r.left - 6}px`; ring.style.top = `${r.top - 6}px`; ring.style.width = `${r.width + 12}px`; ring.style.height = `${r.height + 12}px`;
    const w = Math.min(340, window.innerWidth - 32);
    const left = Math.min(Math.max(16, r.right + 16 + w > window.innerWidth ? r.left : r.right + 16), window.innerWidth - w - 16);
    const below = r.right + 16 + w > window.innerWidth;
    pop.style.width = `${w}px`;
    pop.style.left = `${left}px`;
    pop.style.top = `${Math.min(window.innerHeight - 230, below ? r.bottom + 14 : Math.max(16, r.top - 8))}px`;
  }
  function draw() {
    const s = STEPS[i];
    render(pop, html`<p class="tour-step">Step ${i + 1} of ${STEPS.length}</p><h2 id="tour-title" tabindex="-1">${s.title}</h2><p>${s.text}</p>
      <div class="tour-foot"><button type="button" class="linkish" data-skip>${i === STEPS.length - 1 ? 'Close' : 'Skip tour'}</button>
      <span class="spacer"></span>${i ? html`<button type="button" class="btn sm" data-prev>Back</button>` : ''}<button type="button" class="btn sm lichen" data-next>${i === STEPS.length - 1 ? 'Done' : 'Next'}</button></div>`);
    place();
    pop.querySelector('[data-next]').focus();
  }
  pop.addEventListener('click', (e) => {
    if (e.target.closest('[data-skip]')) end();
    else if (e.target.closest('[data-next]')) { if (i === STEPS.length - 1) end(); else { i++; draw(); } }
    else if (e.target.closest('[data-prev]')) { i--; draw(); }
  });
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); end(); } });
  window.addEventListener('resize', place);
  draw();
}
