// The sample workspace for the STAGING twin and local development (never production: only src/staging.js calls it,
// after checking STAGING = "1"). Fictional people (./test-people.js), a "Marketing" workspace and four projects built
// with the app's own functions, so the data is exactly what real use would make (history, Inbox items, collaborators).
import { createProject, createWorkspace, setProjectMember, setWorkspaceMember } from './projects.js';
import { addChecklistItem, askManager, createTask, setDependency, updateTask } from './tasks.js';
import { addComment, react } from './comments.js';
import { rememberPeople } from './people.js';
import { TEST_PEOPLE } from './test-people.js';
import { addDays, todayIn } from '../public/js/dates.js';
import { nowIso } from './util.js';
import { updateProject } from './projects.js';
import { createField } from './fields.js';
import { upsertLink } from './links.js';
import { setAutomation } from './automations.js';
import { postUpdate } from './status.js';
import { linkRequest } from './integrations/requests.js';
import { rememberAsset } from './integrations/assets.js';
import { projectState } from './projects.js';
import { setCapacity } from './planning.js';
import { SAMPLE_ASSET, SAMPLE_REQUEST } from './staging-roles.js';
import { ensureBoard } from './myboard.js';
import { forgetReportingLines } from './scheduling.js';

const ctx = { waitUntil() {} };

const as = (p) => ({ email: p.email, name: p.name, app: p.app });
// The directory's teams for the fictional people (the workload view's Team filter).
const TEAMS = { 'olive.owner@overyondr.com': 'Marketing', 'ari.admin@overyondr.com': 'Marketing', 'mo.member@overyondr.com': 'Content', 'mae.maker@overyondr.com': 'Design', 'gil.guest@overyondr.com': 'Sales',
  'lee.lead@overyondr.com': 'Marketing', 'dana.designer@overyondr.com': 'Design', 'casey.copy@overyondr.com': 'Content', 'sam.requester@overyondr.com': 'Sales', 'mira.manager@overyondr.com': 'Marketing' };

export async function loadSample(env) {
  // Templates give tasks a start and a due date; a sample change that sets only the due date brings the start with it
  // (so it never lands before the start), and never moves the tasks that wait for it.
  const upd = (who, id, b) => updateTask(env, ctx, who, id, { ...('due_date' in b && !('start_date' in b) ? { start_date: b.due_date } : {}), ...b, shift: false });
  const P = TEST_PEOPLE;
  const today = todayIn('America/Los_Angeles');
  const d = (n) => addDays(today, n);
  await rememberPeople(env, Object.values(P).map((p) => ({ ...p, team: TEAMS[p.email] || null })));
  await env.DB.batch(Object.values(P).filter((p) => p.app).map((p) => env.DB.prepare('INSERT OR REPLACE INTO roles (email, role, name, added_by, added_at) VALUES (?, ?, ?, ?, ?)')
    .bind(p.email, p.app, p.name, 'staging-sample', nowIso())));
  // Reporting lines (src/scheduling.js): who may assign and schedule whom.
  await env.DB.batch(Object.values(P).filter((p) => p.manager).map((p) => env.DB.prepare("INSERT OR REPLACE INTO reporting_lines (email, manager_email, source, updated_by, updated_at) VALUES (?, ?, 'staging', 'staging-sample', ?)")
    .bind(p.email, p.manager, nowIso())));
  forgetReportingLines();
  const olive = as(P.owner);
  const { id: ws } = await createWorkspace(env, olive, { name: 'Marketing' });
  for (const p of Object.values(P)) if (p !== P.owner && p.ws) await setWorkspaceMember(env, olive, ws, { email: p.email, role: p.ws });

  const byTitle = async (projectId) => {
    const { results } = await env.DB.prepare('SELECT id, title FROM tasks WHERE project_id = ?').bind(projectId).all();
    return (t) => (results.find((r) => r.title === t) || {}).id;
  };

  // 1. A campaign in full swing.
  const { id: spring } = await createProject(env, olive, { workspace_id: ws, name: 'Spring campaign', template: 'campaign', start_date: d(-10), color: 'moss' });
  const t = await byTitle(spring);
  const set = (title, b, who = olive) => upd(who, t(title), b);
  await set('Write the campaign brief', { assignee: P.owner.email, status: 'done' });
  await set('Agree the brief with stakeholders', { assignee: P.admin.email, status: 'done' });
  await set('Set the launch date', { assignee: P.owner.email, status: 'done' });
  await set('Write the copy', { assignee: P.member.email, status: 'doing', priority: 'high', tags: ['copy', 'social'], start_date: d(-3), due_date: d(0) });
  await set('Design the creative', { assignee: P.maker.email, status: 'doing', tags: ['design'], start_date: d(-2), due_date: d(1) });
  await set('Build the landing page', { assignee: P.maker.email, due_date: d(3), start_date: d(1), tags: ['web'] });
  await set('Review copy and creative', { assignee: P.admin.email, due_date: d(4) });
  await set('Legal and brand check', { assignee: P.owner.email, due_date: d(-1), priority: 'urgent' });
  await set('Launch', { assignee: P.owner.email });
  await setDependency(env, olive, t('Review copy and creative'), t('Write the copy'), true);
  await setDependency(env, olive, t('Review copy and creative'), t('Design the creative'), true);
  const copy = t('Write the copy');
  await createTask(env, ctx, as(P.member), { parent_id: copy, title: 'Headline options', assignee: P.member.email, status: 'done' });
  await createTask(env, ctx, as(P.member), { parent_id: copy, title: 'Email copy', assignee: P.member.email, due_date: d(0) });
  await createTask(env, ctx, as(P.member), { parent_id: copy, title: 'Social captions', assignee: P.member.email, due_date: d(1) });
  await upd(olive, copy, { description: 'Three channels: **email**, social and the landing page.\n\n- Keep it short\n- One clear call to action\n- Brief: https://requests.overyondrdev.com/' });
  const c1 = await addComment(env, ctx, as(P.admin), copy, { body: `First draft of the email looks great. @{${P.maker.email}} can you match the hero image to the new headline?` });
  await addComment(env, ctx, as(P.maker), copy, { body: `On it. I'll share two options by tomorrow, @{${P.member.email}}.` });
  await react(env, as(P.member), c1.id, { emoji: '👍', on: true });
  await addComment(env, ctx, as(P.owner), t('Legal and brand check'), { body: `@{${P.member.email}} please send me the final copy when it’s ready so legal can look today.` });
  await addChecklistItem(env, olive, t('Launch'), { text: 'Posts scheduled' });
  await addChecklistItem(env, olive, t('Launch'), { text: 'Emails scheduled' });
  await addChecklistItem(env, olive, t('Launch'), { text: 'Team told' });

  // 2. An event, a few weeks out.
  const { id: show } = await createProject(env, as(P.admin), { workspace_id: ws, name: 'Trade show: Las Vegas', template: 'event', start_date: d(4), color: 'sky' });
  const s = await byTitle(show);
  await upd(as(P.admin), s('Confirm the venue and dates'), { assignee: P.admin.email, due_date: d(2) });
  // Ari plans the show but doesn't manage Mo or Mae: their manager (Mira, Dana's line) gives them the work.
  await upd(as(P.manager), s('Book travel and hotels'), { assignee: P.member.email });
  await upd(as(P.designer), s('Order the booth and print'), { assignee: P.maker.email, priority: 'high' });
  await setProjectMember(env, as(P.admin), show, { email: P.guest.email, role: 'viewer' });

  // 3. The content calendar (recurring tasks).
  const { id: content } = await createProject(env, as(P.member), { workspace_id: ws, name: 'Content calendar', template: 'content', start_date: d(-2), color: 'plum' });
  const c = await byTitle(content);
  await upd(as(P.member), c('Monthly newsletter'), { assignee: P.member.email, status: 'doing' });
  await upd(as(P.member), c('Weekly social round-up'), { assignee: P.member.email, due_date: d(2) });
  await createTask(env, ctx, as(P.member), { project_id: content, title: 'Blog: five tips for phone-free events', assignee: P.member.email, due_date: d(6), tags: ['blog'] });
  // Mo needs design but doesn't manage Mae: the task waits, unassigned, and Mo asks Mae's manager (Dana).
  const video0 = await createTask(env, ctx, as(P.member), { project_id: content, title: 'Customer story video', due_date: d(12), tags: ['video'] });
  await askManager(env, ctx, as(P.member), video0.id, { email: P.maker.email, note: 'Could Mae take this one?' });

  // 4. A private project.
  const { id: web } = await createProject(env, olive, { workspace_id: ws, name: 'Website refresh', privacy: 'private', color: 'clay', default_view: 'list' });
  await setProjectMember(env, olive, web, { email: P.maker.email, role: 'member' });
  await createTask(env, ctx, olive, { project_id: web, title: 'Pick three reference sites', assignee: P.maker.email, due_date: d(5) });
  await createTask(env, ctx, olive, { project_id: web, title: 'Page list and navigation', assignee: P.owner.email, due_date: d(8) });

  // Phase 2: verticals and regions, owners and status reminders, effort, go-live dates and channels, a custom field,
  // a linked request, an automation, and a couple of status updates.
  await updateProject(env, olive, spring, { vertical: 'education', region: 'americas', owner: P.owner.email, status_day: 4 });
  await updateProject(env, as(P.admin), show, { vertical: 'commercial', region: 'americas', owner: P.admin.email });
  await updateProject(env, as(P.member), content, { vertical: 'entertainment', region: 'global', owner: P.member.email, status_day: 1 });
  await updateProject(env, olive, web, { region: 'global', owner: P.owner.email });
  const efforts = [['Write the copy', 5], ['Design the creative', 8], ['Build the landing page', 5], ['Review copy and creative', 3], ['Legal and brand check', 1]];
  for (const [title, effort] of efforts) await set(title, { effort });
  await set('Launch', { publish_date: d(6), channel: 'social' });
  await set('Schedule the posts and emails', { publish_date: d(5), channel: 'email', assignee: P.member.email, due_date: d(4), effort: 3 });
  await upd(as(P.member), c('Monthly newsletter'), { publish_date: d(7), channel: 'email', effort: 5 });
  await upd(as(P.member), c('Weekly social round-up'), { publish_date: d(3), channel: 'social', effort: 1 });
  const blog = await env.DB.prepare("SELECT id FROM tasks WHERE title LIKE 'Blog:%' AND project_id = ?").bind(content).first();
  await upd(as(P.member), blog.id, { publish_date: d(8), channel: 'blog', effort: 3 });
  const video = await env.DB.prepare("SELECT id FROM tasks WHERE title = 'Customer story video' AND project_id = ?").bind(content).first();
  await upd(as(P.member), video.id, { publish_date: d(14), channel: 'video', effort: 8 });
  const stage = await createField(env, olive, spring, { name: 'Stage', type: 'select', options: ['Brief', 'Draft', 'Final'] });
  await createField(env, olive, spring, { name: 'Budget', type: 'number' });
  await set('Write the copy', { fields: { [stage.id]: 'Draft' } });
  await set('Design the creative', { fields: { [stage.id]: 'Draft' } });
  await set('Write the campaign brief', { fields: { [stage.id]: 'Final' } });
  await upsertLink(env, olive, t('Write the campaign brief'), { type: 'request', ref_id: 'MR-1042', url: 'https://staging-requests.overyondrdev.com/', title: 'Spring campaign brief', status: 'Approved' });
  await setAutomation(env, olive, spring, 'review_assign', { enabled: true, config: { approver: P.admin.email } });
  await postUpdate(env, olive, spring, { status: 'at_risk', note: 'Copy and creative are in progress. Legal and brand check is overdue; launch date holds if it clears this week.' });
  await postUpdate(env, as(P.member), content, { status: 'on_track', note: 'Newsletter and the weekly round-up are on schedule.' });

  // Personal to-dos for Mo (My Tasks quick add: they go to his board).
  await createTask(env, ctx, as(P.member), { title: 'Expense the photo shoot', due_date: d(1), assign_to_me: true });
  await createTask(env, ctx, as(P.member), { title: 'Read the brand guidelines again', assign_to_me: true });
  await loadRoleDemo(env, ws, { d, olive, spring, content });
  // Everyone's own board, with a few of their own to-dos (src/board-demo.js).
  for (const p of Object.values(P)) await ensureBoard(env, as(p));
  return { workspace: ws, projects: 7 };
}

/**
 * The role bar's demo (src/staging-roles.js): enough for each role to see every feature. Lee Lead runs projects
 * (automations, status updates), Dana Designer and Casey Copy do the work (Dana is over capacity this week), Sam
 * Requester follows the project made from his Marketing Requests request, Mira Manager reads the Portfolio and Workload.
 */
async function loadRoleDemo(env, ws, { d, olive, spring, content }) {
  const upd = (who, id, b) => updateTask(env, ctx, who, id, { ...('due_date' in b && !('start_date' in b) ? { start_date: b.due_date } : {}), ...b, shift: false });
  const P = TEST_PEOPLE;
  const lee = as(P.lead); const dana = as(P.designer); const casey = as(P.copywriter); const mira = as(P.manager);

  // Marketing Requests → this workspace, Campaign launch for every request type (Settings → Integrations), so a request
  // approved in the Requests twin lands here too.
  const ts = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated_by, updated_at) VALUES ('requests_workspace_id', ?, ?, ?)").bind(ws, P.owner.email, ts),
    env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated_by, updated_at) VALUES ('requests_templates', ?, ?, ?)").bind(JSON.stringify({ '*': 'campaign' }), P.owner.email, ts),
  ]);

  // 5. A project made from a Marketing Requests request (approved there by Morgan Manager): brief, files, people.
  const [made] = await linkRequest(env, ctx, {
    ...SAMPLE_REQUEST, url: 'https://staging-requests.overyondrdev.com/', type_id: 'presentation', type_name: 'Event kit', due_date: d(18),
    requester: P.requester.email, approver: 'morgan.manager@overyondr.com', assignees: [P.designer.email, P.copywriter.email],
    brief: [
      { label: 'Objective', value: 'A booth that starts conversations with district leaders at ASCD Annual.' },
      { label: 'Audience', value: 'Superintendents, principals and curriculum leads' },
      { label: 'What we need', value: 'Backdrop, two pull-up banners, a one-page handout and three teaser posts' },
      { label: 'Deadline', value: 'Print files two weeks before the show' },
    ],
    files: [{ kind: 'library', name: 'Spring flyer (draft)', asset_id: SAMPLE_ASSET, url: `https://staging-assets.overyondrdev.com/a/${SAMPLE_ASSET}` }],
  });
  const booth = made.project_id;
  await setProjectMember(env, olive, booth, { email: P.lead.email, role: 'admin' });
  const b = await byTitleIn(env, booth);
  await updateProject(env, olive, booth, { vertical: 'education', region: 'americas', owner: P.designer.email, status_day: 5 });
  await upd(dana, b('Write the campaign brief'), { status: 'done', assignee: P.designer.email });
  await upd(dana, b('Agree the brief with stakeholders'), { status: 'done', assignee: P.designer.email });
  await upd(as(P.lead), b('Write the copy'), { assignee: P.copywriter.email, status: 'doing', start_date: d(-2), due_date: d(2), effort: 3, channel: 'event' });
  await upd(dana, b('Design the creative'), { assignee: P.designer.email, status: 'review', start_date: d(-4), due_date: d(1), effort: 5 });
  await upd(dana, b('Build the landing page'), { assignee: P.designer.email, start_date: d(2), due_date: d(6), effort: 3 });
  await setDependency(env, dana, b('Review copy and creative'), b('Write the copy'), true);
  await setDependency(env, dana, b('Review copy and creative'), b('Design the creative'), true);
  await setDependency(env, dana, b('Legal and brand check'), b('Review copy and creative'), true);
  // The library's draft on the design task: shown with its review state (read live as each person who can see it there).
  const design = b('Design the creative');
  await upsertLink(env, dana, design, { type: 'asset', ref_id: SAMPLE_ASSET, url: `https://staging-assets.overyondrdev.com/a/${SAMPLE_ASSET}`, title: 'Spring flyer (draft)', status: 'In review' });
  await rememberAsset(env, design, SAMPLE_ASSET, P.designer.email);
  await addComment(env, ctx, casey, design, { body: `Love the backdrop. @{${P.designer.email}} can the headline be bigger on the banners?` });
  await addComment(env, ctx, dana, design, { body: `Yes. The draft is in the Asset Library for review, @{${P.lead.email}}.` });
  await addComment(env, ctx, as(P.requester), b(`Deliver: ${SAMPLE_REQUEST.title}`), { body: `Thanks both. @{${P.designer.email}} could we see the handout before Friday?` });
  await setAutomation(env, olive, booth, 'review_assign', { enabled: true, config: { approver: P.lead.email } });
  await setAutomation(env, olive, booth, 'checklist_review', { enabled: true });
  await postUpdate(env, dana, booth, { status: 'on_track', note: 'Brief agreed. Copy and the backdrop design are in progress; the draft is in review in the Asset Library.' });

  // 6. A launch that is behind: Off track, with automations on.
  const { id: launch } = await createProject(env, lee, { workspace_id: ws, name: 'Product launch: Pouch 3', template: 'campaign', start_date: d(-14), color: 'clay' });
  const l = await byTitleIn(env, launch);
  await updateProject(env, lee, launch, { vertical: 'commercial', region: 'emea', owner: P.lead.email, status_day: 2 });
  await upd(lee, l('Write the campaign brief'), { assignee: P.lead.email, status: 'done' });
  await upd(lee, l('Write the copy'), { assignee: P.copywriter.email, status: 'doing', due_date: d(-2), effort: 5, priority: 'high', publish_date: d(4), channel: 'email' });
  await upd(lee, l('Design the creative'), { assignee: P.designer.email, status: 'doing', due_date: d(0), effort: 8, priority: 'urgent' });
  await upd(lee, l('Build the landing page'), { assignee: P.designer.email, due_date: d(0), effort: 5 });
  await upd(lee, l('Schedule the posts and emails'), { assignee: P.copywriter.email, due_date: d(5), publish_date: d(6), channel: 'social', effort: 2 });
  await upd(lee, l('Launch'), { assignee: P.lead.email, publish_date: d(7), channel: 'web' });
  await setDependency(env, lee, l('Review copy and creative'), l('Write the copy'), true);
  await setDependency(env, lee, l('Launch'), l('Review copy and creative'), true);
  const tier = await createField(env, lee, launch, { name: 'Market', type: 'select', options: ['UK', 'France', 'Germany'] });
  await upd(lee, l('Write the copy'), { fields: { [tier.id]: 'UK' } });
  for (const id of ['subtasks_review', 'start_doing', 'assign_creator']) await setAutomation(env, lee, launch, id, { enabled: true });
  await addComment(env, ctx, lee, l('Design the creative'), { body: `@{${P.designer.email}} this is blocking the launch. Can you share where it is by end of day? @{${P.manager.email}} FYI.` });
  await addComment(env, ctx, casey, l('Write the copy'), { body: `@{${P.lead.email}} the French copy needs one more pass; UK is ready.` });
  await postUpdate(env, lee, launch, { status: 'off_track', note: 'Creative is late and the copy is two days over. New launch date to be agreed with Mira this week.' });

  // Dana is over capacity this week (Workload): 6 points a week, with more than that due now (the launch's creative and page).
  await setCapacity(env, mira, { workspace: ws, email: P.designer.email, points: 6 });

  // 7. Last season's campaign, finished and archived (the Portfolio's "archived" filter, Trash and restore).
  const { id: old } = await createProject(env, lee, { workspace_id: ws, name: 'Back to school 2026', template: 'content', start_date: d(-120), color: 'sky' });
  const { results: oldTasks } = await env.DB.prepare('SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULL').bind(old).all();
  for (const t of oldTasks) await upd(lee, t.id, { status: 'done' });
  await postUpdate(env, lee, old, { status: 'on_track', note: 'Delivered. 18 posts, 4 emails and the parent guide went out on time.' });
  await projectState(env, lee, old, 'archive');

  // The Manager's week: Mira follows the spring campaign and asks for the update; Lee answers.
  await setProjectMember(env, olive, spring, { email: P.manager.email, role: 'viewer' });
  await addComment(env, ctx, mira, b('Design the creative'), { body: `@{${P.lead.email}} please add the booth to Friday's portfolio review.` });
  await createTask(env, ctx, lee, { project_id: content, title: 'Case study: first-year results', assignee: P.copywriter.email, due_date: d(9), publish_date: d(12), channel: 'blog', effort: 3, tags: ['blog'] });
  await createTask(env, ctx, mira, { title: 'Agree Q1 priorities with Lee', due_date: d(2), assign_to_me: true });
  return { booth, launch, archived: old };
}

async function byTitleIn(env, projectId) {
  const { results } = await env.DB.prepare('SELECT id, title FROM tasks WHERE project_id = ?').bind(projectId).all();
  return (t) => (results.find((r) => r.title === t) || {}).id;
}
