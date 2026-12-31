// Hand off the baton and ask for help (owner, 31 Dec 2026; src/asks.js). Staging's fictional lines (src/test-people.js
// TEST_LINES): Olive > Mira > Mo and Mae; Olive > Lee > Dana and Casey.
import { test, expect } from '@playwright/test';
import { P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('asking your manager for help: they take it on, due when their workload reaches it; their manager sees it under My team', async ({ browser }) => {
  const mo = await pageAs(browser, P.member);
  const spring = (await projects(mo))['Spring campaign'];
  const t = await req(mo).post('/api/tasks', { project_id: spring.id, title: 'Sign off the spring budget', assignee: P.manager, due_date: '2027-02-10', ask_note: 'Needs your sign-off' });
  expect(t.assignee).toBeNull(); // Mira is Mo's manager: a request, not an assignment

  const mira = await pageAs(browser, P.manager);
  await mira.goto('/handoffs');
  await settle(mira);
  const item = mira.locator('.ho-item', { hasText: 'Sign off the spring budget' });
  await expect(item).toContainText('asks for your help');
  await expect(item).toContainText('Needs your sign-off');
  // Nobody picks the date: it's due when Mira's workload reaches it (src/fit.js), shown on the request.
  await expect(item).toContainText('your work reaches it');
  await item.getByRole('button', { name: 'I’ll take it' }).click();
  // The expert sizes it (never the person asking); its date follows from her workload.
  const dlg = mira.getByRole('dialog', { name: 'Take it on' });
  await dlg.getByLabel('How big is it?').selectOption('3');
  await expect(dlg).toContainText('from your workload');
  await dlg.getByRole('button', { name: 'I’ll take it' }).click();
  await expect.poll(async () => {
    const x = (await req(mira).get(`/api/tasks/${t.id}`)).task;
    return x.assignee === P.manager && x.effort === 3 && /^\d{4}-\d{2}-\d{2}$/.test(x.due_date || '');
  }).toBe(true);

  // Olive (above Mira) sees what was asked of her team.
  const olive = await pageAs(browser, P.owner);
  await olive.goto('/handoffs?tab=team');
  await settle(olive);
  await expect(olive.locator('.ho-item', { hasText: 'Sign off the spring budget' })).toContainText('Taken');
});

test('a peer says no with a reason; giving work down your line is direct', async ({ browser }) => {
  const mo = await pageAs(browser, P.member);
  const spring = (await projects(mo))['Spring campaign'];
  const t = await req(mo).post('/api/tasks', { project_id: spring.id, title: 'Retouch the hero photo', assignee: P.maker });
  const mae = await pageAs(browser, P.maker);
  await mae.goto(`/p/${spring.id}/list?task=${t.id}`);
  await settle(mae);
  const block = mae.locator('.handoff');
  await expect(block).toContainText('asks for your help');
  await block.getByRole('button', { name: 'Say no' }).click();
  const dlg = mae.getByRole('dialog', { name: 'Say no' });
  await dlg.getByLabel('Why, in a few words').fill('Booked on the brochure this week');
  await dlg.getByRole('button', { name: 'Say no' }).click();
  await expect(block).toHaveCount(0);

  const olive = await pageAs(browser, P.owner);
  const given = await req(olive).post('/api/tasks', { project_id: spring.id, title: 'Plan the Q2 calendar', assignee: P.member, due_date: '2027-03-01' });
  expect(given.assignee).toBe(P.member); // Mo is in Olive's line
});
