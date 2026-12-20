// Collaboration and alerts: comment with an @mention, the Inbox of the person mentioned, reading it, presence-lite;
// quick add (Q) with a natural date; the command palette (Ctrl/Cmd+K).
import { test, expect } from '@playwright/test';
import { P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('comment with an @mention → it lands in their Inbox, bundled; opening it reads it', async ({ browser }) => {
  const mo = await pageAs(browser, P.member);
  const spring = (await projects(mo))['Spring campaign'];
  const task = (await req(mo).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Build the landing page');
  await mo.goto(`/p/${spring.id}/board?task=${task.id}`);
  await settle(mo);
  await expect(mo.locator('#d-title')).toHaveValue('Build the landing page');
  const box = mo.getByLabel('Write a comment');
  await box.click();
  await box.pressSequentially('Looks close. @Ma');
  await expect(mo.locator('#mention-list [role=option]', { hasText: 'Mae Maker' })).toBeVisible();
  await mo.keyboard.press('Enter');
  await box.pressSequentially('can you check the mobile hero?');
  await mo.keyboard.press('Control+Enter');
  await expect(mo.locator('.comment', { hasText: 'can you check the mobile hero?' })).toBeVisible();
  await expect(mo.locator('.comment .mention', { hasText: '@Mae Maker' })).toBeVisible();
  await expect(mo.locator('.toast')).toContainText('Mae Maker will see it');

  const mae = await pageAs(browser, P.maker);
  await mae.goto('/inbox');
  await settle(mae);
  const item = mae.locator('.ib-item', { hasText: 'Build the landing page' });
  await expect(item).toHaveClass(/unread/);
  await expect(item).toContainText('Mo mentioned you');
  await expect(item).toContainText('can you check the mobile hero?');
  await expect(mae.locator('#side [data-nav="inbox"] .y-sb-cnt')).toBeVisible();
  await item.locator('.ib-main').click();
  await expect(mae.locator('#task-pane')).toBeVisible();
  await expect(item).not.toHaveClass(/unread/);
  // Mae replies; Mo follows the task (he commented), so it's in his Inbox as a reply.
  await mae.getByLabel('Write a comment').fill('On it, two options by tomorrow.');
  await mae.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(mae.locator('.comment', { hasText: 'two options' })).toBeVisible();
  const moInbox = await req(mo).get('/api/inbox?filter=unread');
  expect(moInbox.items.some((i) => i.task_title === 'Build the landing page' && i.kinds.includes('comment'))).toBeTruthy();
});

test('reactions, followers and "updated by" (presence-lite)', async ({ browser }) => {
  const mo = await pageAs(browser, P.member);
  const spring = (await projects(mo))['Spring campaign'];
  const task = (await req(mo).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Write the copy');
  await mo.goto(`/p/${spring.id}/board?task=${task.id}`);
  await settle(mo);
  const c = mo.locator('.comment').first();
  await c.getByRole('button', { name: 'Add a reaction' }).click();
  await mo.getByRole('menuitem', { name: '🎉' }).click();
  await expect(c.getByRole('button', { name: /🎉 1/ })).toBeVisible();
  // Someone else changes the task: Mo's board shows it within a poll (15 s).
  await mo.keyboard.press('Escape');
  const ari = await pageAs(browser, P.admin);
  await req(ari).patch(`/api/tasks/${task.id}`, { priority: 'urgent' });
  await expect(mo.locator('.card-task', { hasText: 'Write the copy' }).locator('.ct-flash')).toContainText('Updated by Ari', { timeout: 25_000 });
});

test('quick add with Q and a natural date; the command palette finds and creates', async ({ browser }) => {
  const page = await pageAs(browser, P.member);
  await page.goto('/my');
  await settle(page);
  await page.keyboard.press('q');
  const dlg = page.getByRole('dialog', { name: 'New task' });
  await expect(dlg).toBeVisible();
  await dlg.getByLabel('Task').fill('Order sample pouches tomorrow #events !high');
  await expect(dlg.locator('#qd-preview')).toContainText('due Tomorrow');
  await dlg.getByLabel('Task').press('Enter');
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('.mt-row', { hasText: 'Order sample pouches' })).toBeVisible();
  await expect(page.locator('.mt-row', { hasText: 'Order sample pouches' }).locator('.due')).toContainText('Tomorrow');
  // Tags stay out of sight on rows (owner, 19 Dec 2026); the task panel has them.
  await expect(page.locator('.mt-row', { hasText: 'Order sample pouches' })).not.toContainText('#events');
  await page.locator('.mt-row', { hasText: 'Order sample pouches' }).locator('[data-open]').first().click();
  await expect(page.locator('#task-pane .tags-edit')).toContainText('#events');
  await page.keyboard.press('Escape');
  await expect(page.locator('#task-pane')).toHaveCount(0);
  // My Tasks' own quick add.
  await page.getByLabel('Add a task for yourself').fill('Call the printer fri');
  await page.getByLabel('Add a task for yourself').press('Enter');
  await expect(page.locator('.mt-row', { hasText: 'Call the printer' })).toBeVisible();
  // Ctrl/Cmd+K: find a project and go there.
  await page.keyboard.press('Control+k');
  const pal = page.getByRole('dialog', { name: 'Command palette' });
  await expect(pal).toBeVisible();
  await pal.getByRole('combobox').fill('trade');
  await expect(pal.getByRole('option', { name: /Trade show: Las Vegas/ }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#page-title')).toHaveText('Trade show: Las Vegas');
  // …and search finds a task.
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('venue');
  await expect(page.getByRole('option', { name: /Confirm the venue and dates/ })).toBeVisible();
});

test('the Inbox stays calm: due dates come once, Done takes items out', async ({ browser }) => {
  const mo = await pageAs(browser, P.member);
  await mo.goto('/inbox');
  await settle(mo);
  const n = await mo.locator('.ib-item').count();
  expect(n).toBeGreaterThan(0);
  const titles = await mo.locator('.ib-task').allTextContents();
  expect(new Set(titles).size).toBe(titles.length); // one row per task
  await mo.locator('.ib-item').first().getByRole('button', { name: 'Done: take it out of the Inbox' }).click();
  await expect(mo.locator('.ib-item')).toHaveCount(n - 1);
});
