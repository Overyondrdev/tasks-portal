// The email rule in a real browser (handbook 06 "Emails to people"; src/emailrule.js): Settings → Email settings shows
// "Asked to act" locked on, Mentions and the Daily summary as choices; an ask (a task given to someone in Review) lands
// in the staging Outbox right away with its subject; the one-click link turns an optional email off without a session.
import { test, expect } from '@playwright/test';
import { P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('Email settings: asks locked on, mentions and the daily summary are the person’s choice', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { viewport: { width: 375, height: 800 } });
  await page.goto('/settings#email');
  await settle(page);
  const panel = page.locator('#email');
  await expect(panel.getByRole('heading', { name: 'Email settings' })).toBeVisible();
  const asks = panel.getByLabel(/Asked to act/);
  await expect(asks).toBeChecked();
  await expect(asks).toBeDisabled();
  const mentions = panel.getByRole('checkbox', { name: /Mentions/ });
  await expect(mentions).toBeChecked();
  await mentions.uncheck();
  await expect(page.locator('.toast').filter({ hasText: 'Saved' })).toBeVisible();
  expect((await req(page).get('/api/me')).prefs.email_mentions).toBe(false);
  const summary = panel.getByLabel('Daily summary');
  await expect(summary).toHaveValue('off');
  await summary.selectOption('10');
  await expect.poll(async () => (await req(page).get('/api/me')).prefs).toMatchObject({ digest: true, digest_hour: 10, email_asks: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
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
  expect(mail.text).toContain('/settings#email');
});

test('one-click unsubscribe needs a valid signature; GET opens the settings', async ({ browser }) => {
  const page = await pageAs(browser, P.member);
  await page.goto('/');
  const bad = await page.context().request.post('/email/unsubscribe?t=abcdefgh.abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq', { headers: { cookie: '' } });
  expect(bad.status()).toBe(400);
  const get = await page.context().request.get('/email/unsubscribe?t=x', { maxRedirects: 0 });
  expect(get.status()).toBe(302);
  expect(get.headers().location).toBe('/settings#email');
});
