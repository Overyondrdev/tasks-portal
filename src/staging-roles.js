// Staging only: the owner's ROLE BAR and WALKTHROUGH (as in the Marketing Requests twin), so an owner can see each role's
// screens and flows without a second Google account. Nothing here runs unless STAGING = "1": every function is reached
// only from stagingRoute() (a plain 404 in production) or withRibbon() (applied only on staging), and the bar's script
// is served from /__staging/rolebar.js, never from public/ (scripts/check.mjs fails if public/ ever mentions it).
//
// How it works: an owner signed in with their own Yondr account (OWNER_EMAILS on the staging Worker) clicks a role. That
// sets the same 2-hour staging test session "Try it as someone else" uses (yondr_test_session, signed with the
// staging-only key) for a fictional person. Their real session is untouched, so "Back to me" (or the 2 hours running
// out) returns to it. The end-to-end tests stand in for the owner with a CI-key-only cookie for Olive Owner
// (yondr_test_owner); on localhost (npm run dev) DEV_EMAIL is the owner and the bar switches the dev_as cookie instead.
import { TEST_PEOPLE } from './test-people.js';
import { readCookie, verifySession } from './yondr-session.js';

// The Asset Library twin's sample draft, open for feedback (staging-assets /a/smpflyerdraft), linked to a task by the
// sample (src/sample.js); and the sample request from the Marketing Requests twin (same fictional people there), with a
// fixed link id so a reset makes the same project again.
export const SAMPLE_ASSET = 'smpflyerdraft';
export const SAMPLE_REQUEST = { link_id: 'demo-ascd-booth-kit', request_ref: 'MR-DEMO-1', title: 'ASCD Annual booth kit' };

const P = TEST_PEOPLE;
/** The roles on the bar: the account types of Yondr Tasks, each a fictional person of the sample workspace. */
export const ROLE_PEOPLE = {
  lead: { email: P.lead.email, name: P.lead.name, label: 'Marketing lead', what: 'runs the team’s projects (workspace owner)' },
  designer: { email: P.designer.email, name: P.designer.name, label: 'Designer', what: 'does the design work (member)' },
  copywriter: { email: P.copywriter.email, name: P.copywriter.name, label: 'Copywriter', what: 'writes the copy (member)' },
  requester: { email: P.requester.email, name: P.requester.name, label: 'Requester', what: 'follows the project made from his request (viewer)' },
  manager: { email: P.manager.email, name: P.manager.name, label: 'Manager', what: 'reads the Portfolio and the Workload (workspace admin)' },
};
export const OWNER_STAND_IN_COOKIE = 'yondr_test_owner';

/** The fictional owner's stand-in session (end-to-end tests only; minted with a CI key), or null. Staging only. */
export async function ownerStandIn(request, env) {
  if (!env || env.STAGING !== '1' || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, OWNER_STAND_IN_COOKIE);
  if (!token) return null;
  const user = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
  return user && user.email === P.owner.email ? user.email : null;
}

const RQ = 'https://staging-requests.overyondrdev.com';
const AS = 'https://staging-assets.overyondrdev.com';

/** The walkthrough: each role's flow as numbered steps that land on the right screen with the demo data. */
export async function walkthrough(env) {
  const { results: projects } = await env.DB.prepare('SELECT id, name, source_ref FROM projects WHERE trashed_at IS NULL AND is_personal = 0').all();
  const proj = (name, view = '') => {
    const p = projects.find((x) => x.name === name);
    return p ? `/p/${p.id}${view ? `/${view}` : ''}` : '/my';
  };
  // The sample's request project; once the Requests twin's own demo request of the same title has been linked, it is
  // that request's project (src/staging.js reuseDemoProject), under Requests' link id.
  const booth = projects.find((x) => x.source_ref === SAMPLE_REQUEST.link_id) || projects.find((x) => x.name === SAMPLE_REQUEST.title);
  const boothUrl = (view = '') => (booth ? `/p/${booth.id}${view ? `/${view}` : ''}` : '/my');
  const task = async (projectName, title) => {
    const row = await env.DB.prepare('SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.name = ? AND t.title = ? AND t.trashed_at IS NULL LIMIT 1')
      .bind(projectName, title).first();
    return row ? `/t/${row.id}` : proj(projectName);
  };
  const boothName = booth ? booth.name : SAMPLE_REQUEST.title;
  return {
    lead: [
      ['Your home: My Tasks, grouped Overdue, Today, Next 7 days, Later', '/my'],
      ['A launch that is behind: the board, with the Off track update', proj('Product launch: Pouch 3', 'board')],
      ['Automations on this project (Project menu → Automations)', proj('Product launch: Pouch 3', 'board')],
      ['The timeline: dependency arrows from copy to review to launch', proj('Product launch: Pouch 3', 'timeline')],
      ['Post this week’s status update', proj('Product launch: Pouch 3', 'updates')],
      ['Your Inbox: @mentions and replies that need you', '/inbox'],
    ],
    designer: [
      ['My Tasks: what is due today, and what is overdue', '/my'],
      ['The design task with the Asset Library draft and its review state', await task(boothName, 'Design the creative')],
      ['The brief from Marketing Requests, at the top of the project', boothUrl('board')],
      ['Your Inbox: Casey and Lee mentioned you', '/inbox'],
      ['Workload: you are over capacity this week', '/workload'],
    ],
    copywriter: [
      ['My Tasks: the French copy is overdue', '/my'],
      ['The copy task: custom field “Market”, comments and a reply', await task('Product launch: Pouch 3', 'Write the copy')],
      ['Content calendar: what goes live, by channel', '/calendar'],
      ['Your Inbox', '/inbox'],
    ],
    requester: [
      ['The project made from your request: progress and the brief', boothUrl('board')],
      ['The Deliver task you follow (you can see it, not change it)', await task(boothName, `Deliver: ${SAMPLE_REQUEST.title}`)],
      ['Your Inbox: replies on what you follow', '/inbox'],
    ],
    manager: [
      ['Portfolio: every project, On track / At risk / Off track', '/portfolio'],
      ['Workload: the whole team, Dana over capacity (set capacity here)', '/workload'],
      ['Content calendar across projects', '/calendar'],
      ['Status updates of the late launch', proj('Product launch: Pouch 3', 'updates')],
    ],
  };
}

/** Across the twins: a request goes from Marketing Requests to a project here and back. */
export function crossToolFlow() {
  return [
    ['Marketing Requests (staging): as the Requester, submit a request for a presentation', `${RQ}/new`, null],
    ['Marketing Requests: as the Approver, approve it (it lands in the Marketing workspace here, Campaign launch)', `${RQ}/approvals`, null],
    ['Here, as the Designer: the new project appears in My Tasks, with the brief at the top', '/my', 'designer'],
    ['Work it: complete the Deliver task and a couple of template tasks', '/my', 'designer'],
    [`Back to you (the library knows you, not our fictional people): open “Design the creative” in the new project, Link an asset and paste ${AS}/a/${SAMPLE_ASSET}`, '/my', 'me'],
    ['Asset Library (staging): approve the draft’s current version in its review', `${AS}/a/${SAMPLE_ASSET}#review`, null],
    ['Here: open the task again. The approval moved it to Done (activity: “Asset Library review: Approved”)', '/my', 'me'],
    ['Marketing Requests: the request shows the project’s progress; when every task is done it is ready to deliver', `${RQ}/`, null],
  ];
}

/** The role bar's styles (added to the staging stylesheet). */
export const ROLEBAR_CSS = `.stg-rolebar{position:relative;z-index:31;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 56px 8px 16px;background:#F4F9D1;border-bottom:2px solid #1C300B;color:#1C300B;font:600 14px/1.3 'Inter Tight',Arial,sans-serif;box-sizing:border-box;width:100%}
.stg-rolebar .rb-tag{font:700 11px/1 'Inter Tight',Arial,sans-serif;letter-spacing:.14em;text-transform:uppercase;background:#B3261E;color:#fff;border-radius:999px;padding:5px 9px}
.stg-rolebar .rb-btns,.stg-rolebar .rb-end{display:flex;flex-wrap:wrap;gap:6px}
.stg-rolebar button,.stg-rolebar a.rb-link{font:700 14px/1 'Inter Tight',Arial,sans-serif;height:36px;padding:0 14px;border-radius:999px;border:1.5px solid #1C300B;background:#fff;color:#1C300B;cursor:pointer;display:inline-flex;align-items:center;text-decoration:none;white-space:nowrap}
.stg-rolebar button[aria-pressed=true]{background:#1C300B;color:#DAFF6B}
.stg-rolebar button:focus-visible,.stg-rolebar a.rb-link:focus-visible{outline:3px solid #1C300B;outline-offset:2px}
.stg-rolebar .rb-now{min-width:0;flex:1 1 220px}
.stg-rolebar .rb-now strong{font-weight:700}
.stg-rolebar .rb-pick{display:none}.stg-rolebar .rb-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.stg-rolebar select{font:700 14px/1 'Inter Tight',Arial,sans-serif;height:34px;border-radius:999px;border:1.5px solid #1C300B;background:#fff;color:#1C300B;padding:0 10px;max-width:100%}
.stg-rolebar select:focus-visible{outline:3px solid #1C300B;outline-offset:2px}
@media (min-width:721px){.stg-rolebar{position:sticky;top:0}body:has(>.stg-rolebar) .y-sb{top:var(--stg-rb,54px);height:calc(100dvh - var(--stg-rb,54px))}}
@media (max-width:640px){.stg-rolebar{padding:6px 56px 6px 12px;gap:6px;flex-wrap:nowrap;font-size:13px}.stg-rolebar .rb-now{display:none}.stg-rolebar .rb-btns{display:none}.stg-rolebar .rb-pick{display:block;flex:1;min-width:0}.stg-rolebar select{width:100%}.stg-rolebar button,.stg-rolebar a.rb-link{height:34px;padding:0 11px;font-size:13px}.stg-rolebar .rb-tag{display:none}}
.stg-flows .card h2,.stg-cross h2{margin-top:0}
.stg-flows{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.stg-flows ol,.stg-cross ol{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.stg-page button.step,.stg-page a.step{width:100%;box-sizing:border-box;display:flex;gap:10px;align-items:center;text-align:left;background:#fff;color:#1C300B;border:1.5px solid #D3D6C8;border-radius:12px;padding:10px 12px;font:600 15px/1.35 'Inter Tight',Arial,sans-serif;text-decoration:none}
.stg-page button.step:hover,.stg-page a.step:hover{border-color:#1C300B}
.stg-page .n{flex:none;width:24px;height:24px;border-radius:50%;background:#DAFF6B;display:grid;place-items:center;font-size:13px}
.stg-page .ext{margin-left:auto;font-size:12px;color:#4F6B35;white-space:nowrap}
`;

/** The role bar's script (served at /__staging/rolebar.js on staging only). Inserts the bar for owners. */
export const ROLEBAR_JS = `// Staging only (src/staging-roles.js): the owner's role bar.
(async () => {
  let d;
  try {
    const r = await fetch('/__staging/roles.json', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!r.ok) return;
    d = await r.json();
  } catch { return; }
  if (!d.owner) return;
  const el = (tag, attrs = {}, text) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const acting = d.roles.find((r) => r.email === d.acting);
  const bar = el('div', { class: 'stg-rolebar', role: 'region', 'aria-label': 'Staging: view as a role' });
  bar.append(el('span', { class: 'rb-tag' }, 'Staging'));
  const now = el('span', { class: 'rb-now', 'aria-live': 'polite' });
  now.append('You’re viewing as ');
  now.append(el('strong', {}, acting ? acting.label : d.acting ? d.acting : 'yourself'));
  now.append(acting ? ': ' + acting.name + ' (' + acting.what + ')' : d.acting ? '' : ' (' + d.me + ')');
  bar.append(now);
  const btns = el('span', { class: 'rb-btns', role: 'group', 'aria-label': 'View as' });
  for (const r of d.roles) btns.append(el('button', { type: 'button', 'data-role': r.id, 'aria-pressed': String(r.email === d.acting) }, r.label));
  bar.append(btns);
  // Phones: one compact "View as" menu instead of a row of buttons (the bar must not eat the screen).
  const pick = el('label', { class: 'rb-pick' });
  pick.append(el('span', { class: 'rb-sr' }, 'View as'));
  const sel = el('select', { 'aria-label': 'View as' });
  sel.append(el('option', { value: 'me' }, 'View as: yourself'));
  for (const r of d.roles) { const o = el('option', { value: r.id }, 'View as: ' + r.label); if (r.email === d.acting) o.selected = true; sel.append(o); }
  pick.append(sel);
  bar.append(pick);
  const end = el('span', { class: 'rb-end' });
  if (d.acting) end.append(el('button', { type: 'button', 'data-role': 'me' }, 'Back to me'));
  end.append(el('a', { class: 'rb-link', href: '/__staging/flows' }, 'Walkthrough'));
  bar.append(end);
  document.body.prepend(bar);
  // The app's sidebar (UI kit) sits below the bar: tell it how tall the bar is.
  const size = () => document.documentElement.style.setProperty('--stg-rb', bar.offsetHeight + 'px');
  size();
  addEventListener('resize', size);
  const switchTo = async (role) => {
    bar.querySelectorAll('button, select').forEach((x) => (x.disabled = true));
    const res = await fetch('/__staging/act', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-yondr-tasks': '1' },
      body: JSON.stringify({ role }),
    }).catch(() => null);
    if (!res || !res.ok) { bar.querySelectorAll('button, select').forEach((x) => (x.disabled = false)); now.textContent = 'That didn’t work. Reload and try again.'; return; }
    // The same project or task if this person may see it, otherwise their My Tasks.
    let to = '/my';
    const m = location.pathname.match(/^\\/(p|t)\\/([\\w-]+)/);
    if (m) {
      const api = m[1] === 'p' ? '/api/projects/' + m[2] : '/api/tasks/' + m[2];
      const ok = await fetch(api, { credentials: 'same-origin' }).then((x) => x.ok).catch(() => false);
      if (ok) to = location.pathname + location.search;
    } else if (['/my', '/inbox', '/workload', '/calendar', '/portfolio'].includes(location.pathname)) to = location.pathname;
    location.assign(to);
  };
  bar.addEventListener('click', (e) => { const b = e.target.closest('button[data-role]'); if (b) switchTo(b.dataset.role); });
  sel.addEventListener('change', () => switchTo(sel.value));
})();
`;
