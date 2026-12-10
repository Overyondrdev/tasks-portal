// The sample workspace for the STAGING twin and local development (never production: only src/staging.js calls it,
// after checking STAGING = "1"). Fictional people (./test-people.js), a "Marketing" workspace and four projects built
// with the app's own functions, so the data is exactly what real use would make (history, Inbox items, collaborators).
import { createProject, createWorkspace, setProjectMember, setWorkspaceMember } from './projects.js';
import { addChecklistItem, createTask, setDependency, updateTask } from './tasks.js';
import { addComment, react } from './comments.js';
import { rememberPeople } from './people.js';
import { TEST_PEOPLE } from './test-people.js';
import { addDays, todayIn } from '../public/js/dates.js';
import { nowIso } from './util.js';

const ctx = { waitUntil() {} };
const as = (p) => ({ email: p.email, name: p.name, app: p.app });

export async function loadSample(env) {
  const P = TEST_PEOPLE;
  const today = todayIn('America/Los_Angeles');
  const d = (n) => addDays(today, n);
  await rememberPeople(env, Object.values(P));
  await env.DB.batch(Object.values(P).filter((p) => p.app).map((p) => env.DB.prepare('INSERT OR REPLACE INTO roles (email, role, name, added_by, added_at) VALUES (?, ?, ?, ?, ?)')
    .bind(p.email, p.app, p.name, 'staging-sample', nowIso())));
  const olive = as(P.owner);
  const { id: ws } = await createWorkspace(env, olive, { name: 'Marketing' });
  for (const p of Object.values(P)) if (p !== P.owner) await setWorkspaceMember(env, olive, ws, { email: p.email, role: p.ws });

  const byTitle = async (projectId) => {
    const { results } = await env.DB.prepare('SELECT id, title FROM tasks WHERE project_id = ?').bind(projectId).all();
    return (t) => (results.find((r) => r.title === t) || {}).id;
  };

  // 1. A campaign in full swing.
  const { id: spring } = await createProject(env, olive, { workspace_id: ws, name: 'Spring campaign', template: 'campaign', start_date: d(-10), color: 'moss' });
  const t = await byTitle(spring);
  const set = (title, b, who = olive) => updateTask(env, ctx, who, t(title), b);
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
  await updateTask(env, ctx, olive, copy, { description: 'Three channels: **email**, social and the landing page.\n\n- Keep it short\n- One clear call to action\n- Brief: https://requests.overyondrdev.com/' });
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
  await updateTask(env, ctx, as(P.admin), s('Confirm the venue and dates'), { assignee: P.admin.email, due_date: d(2) });
  await updateTask(env, ctx, as(P.admin), s('Book travel and hotels'), { assignee: P.member.email });
  await updateTask(env, ctx, as(P.admin), s('Order the booth and print'), { assignee: P.maker.email, priority: 'high' });
  await setProjectMember(env, as(P.admin), show, { email: P.guest.email, role: 'viewer' });

  // 3. The content calendar (recurring tasks).
  const { id: content } = await createProject(env, as(P.member), { workspace_id: ws, name: 'Content calendar', template: 'content', start_date: d(-2), color: 'plum' });
  const c = await byTitle(content);
  await updateTask(env, ctx, as(P.member), c('Monthly newsletter'), { assignee: P.member.email, status: 'doing' });
  await updateTask(env, ctx, as(P.member), c('Weekly social round-up'), { assignee: P.member.email, due_date: d(2) });
  await createTask(env, ctx, as(P.member), { project_id: content, title: 'Blog: five tips for phone-free events', assignee: P.member.email, due_date: d(6), tags: ['blog'] });
  await createTask(env, ctx, as(P.member), { project_id: content, title: 'Customer story video', assignee: P.maker.email, due_date: d(12), tags: ['video'] });

  // 4. A private project.
  const { id: web } = await createProject(env, olive, { workspace_id: ws, name: 'Website refresh', privacy: 'private', color: 'clay', default_view: 'list' });
  await setProjectMember(env, olive, web, { email: P.maker.email, role: 'member' });
  await createTask(env, ctx, olive, { project_id: web, title: 'Pick three reference sites', assignee: P.maker.email, due_date: d(5) });
  await createTask(env, ctx, olive, { project_id: web, title: 'Page list and navigation', assignee: P.owner.email, due_date: d(8) });

  // Personal to-dos for Mo (My Tasks quick add).
  await createTask(env, ctx, as(P.member), { title: 'Expense the photo shoot', due_date: d(1), assign_to_me: true });
  await createTask(env, ctx, as(P.member), { title: 'Read the brand guidelines again', assign_to_me: true });
  return { workspace: ws, projects: 4 };
}
