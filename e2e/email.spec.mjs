// The email rule in a real browser (handbook 06 "Emails to people"; src/emailrule.js): Settings → Email settings shows
// "Asked to act" locked on, Mentions and the Daily summary as choices; an ask (a task given to someone in Review) lands
// in the staging Outbox right away with its subject; the one-click link turns an optional email off without a session.
import { test, expect } from '@playwright/test';
import { P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('Email settings: three choices; asks never off; roundup times only when a roundup is picked', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { viewport: { width: 375, height: 800 } });
  await page.goto('/settings#email'); // the old link: it opens Your profile's Email settings
  await settle(page);
  await expect(page).toHaveURL(/\/profile#email$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Your profile' })).toBeVisible();
  const panel = page.locator('#email');
  await expect(panel.getByRole('heading', { name: 'Email settings' })).toBeVisible();
  const asks = panel.getByLabel('Asked to act');
  await expect(asks).toHaveValue('now');
  await expect(asks.locator('option')).toHaveText(['Email right away', 'Email twice a day']);
  await expect(panel.getByLabel('Mentioned')).toHaveValue('now');
  await expect(panel.getByLabel('Everything else')).toHaveValue('off');
  await expect(panel.getByLabel(/Roundups at/)).toBeHidden();
  await panel.getByLabel('Mentioned').selectOption('off');
  await expect(page.locator('.toast').filter({ hasText: 'Saved' })).toBeVisible();
  await expect(panel.locator('[data-why=mention_mode]')).toContainText('No emails for mentions');
  await panel.getByLabel('Everything else').selectOption('weekly');
  await expect(panel.getByLabel(/Roundups at/)).toBeVisible();
  await expect(panel.getByLabel('Weekly on')).toBeVisible();
  await expect(panel.getByLabel(/only on working days/)).toBeHidden();
  await panel.getByLabel(/Roundups at/).selectOption('10');
  await expect.poll(async () => (await req(page).get('/api/me')).prefs).toMatchObject({ mention_mode: 'off', other_mode: 'weekly', roundup_hour: 10, roundup_day: 1, ask_mode: 'now' });
  // The keyboard reaches every choice.
  await panel.getByLabel('Asked to act').focus();
  await page.keyboard.press('Tab');
  await expect(panel.getByLabel('Mentioned')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('your picture at the foot of the sidebar opens Your profile, with Email settings in place', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { viewport: { width: 1280, height: 800 } });
  await page.goto('/my');
  await settle(page);
  const me = page.locator('#side .y-sb-me');
  await expect(me).toHaveAttribute('href', '/profile');
  await me.click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Your profile' })).toBeVisible();
  await expect(page.locator('#email').getByRole('heading', { name: 'Email settings' })).toBeVisible();
});

test('an ask goes out right away (the Outbox on staging): “Review: <task>”', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  const spring = (await projects(page))['Spring campaign'];
  const t = await req(page).post('/api/tasks', { project_id: spring.id, title: 'E2E review ask' });
  await req(page).patch(`/api/tasks/${t.id}`, { status: 'review', assignee: P.member });
  const box = await req(page).get('/__staging/outbox.json');
  // The project's "Moved to Review → approver" rule may hand it on to its approver: then they are asked too.
  const mail = box.items.find((m) => m.subject === 'Review: E2E review ask');
  expect(mail, JSON.stringify(box.items.slice(0, 3))).toBeTruthy();
  expect([P.member, P.admin]).toContain(mail.to_email);
  expect(mail.text).toContain('You’re getting this because');
  expect(mail.text).toContain('/profile#email');
});

test('one-click unsubscribe needs a valid signature; GET opens the settings', async ({ browser }) => {
  const page = await pageAs(browser, P.member);
  await page.goto('/');
  const bad = await page.context().request.post('/email/unsubscribe?t=abcdefgh.abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq', { headers: { cookie: '' } });
  expect(bad.status()).toBe(400);
  const get = await page.context().request.get('/email/unsubscribe?t=x', { maxRedirects: 0 });
  expect(get.status()).toBe(302);
  expect(get.headers().location).toBe('/profile#email');
});
