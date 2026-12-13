// Who sees what, through the real UI and API: guests, private projects, viewers, CSRF; signed-out on staging.
import { test, expect, request as pwRequest } from '@playwright/test';
import { BASE, P, pageAs, projects, proxy, req, reset, settle, STAGING } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('a guest sees only the project they were added to, read-only, and can comment', async ({ browser }) => {
  const gil = await pageAs(browser, P.guest);
  const mine = await projects(gil);
  expect(Object.keys(mine)).toEqual(['Trade show: Las Vegas']);
  const owner = await pageAs(browser, P.owner);
  const all = await projects(owner);
  expect((await gil.context().request.get(`/api/projects/${all['Spring campaign'].id}`)).status()).toBe(404);
  await gil.goto(`/p/${mine['Trade show: Las Vegas'].id}/board`);
  await settle(gil);
  await expect(gil.getByRole('button', { name: 'Add task' })).toHaveCount(0);
  await expect(gil.locator('.col-add')).toHaveCount(0);
  const t = (await req(gil).get(`/api/projects/${mine['Trade show: Las Vegas'].id}`)).tasks[0];
  const patch = await gil.context().request.patch(`/api/tasks/${t.id}`, { data: { title: 'x' }, headers: { 'x-yondr-tasks': '1', origin: BASE } });
  expect(patch.status()).toBe(403);
  await gil.goto(`/p/${mine['Trade show: Las Vegas'].id}/board?task=${t.id}`);
  await expect(gil.getByLabel('Write a comment')).toBeVisible();
  await expect(gil.locator('#d-title')).toHaveCount(0);
});

test('private projects stay private; CSRF is enforced', async ({ browser }) => {
  const mo = await pageAs(browser, P.member);
  expect(Object.keys(await projects(mo))).not.toContain('Website refresh');
  const mae = await pageAs(browser, P.maker);
  expect(Object.keys(await projects(mae))).toContain('Website refresh');
  const bad = await mo.context().request.post('/api/tasks', { data: { title: 'x' } });
  expect(bad.status()).toBe(403);
  const cross = await mo.context().request.post('/api/tasks', { data: { title: 'x' }, headers: { 'x-yondr-tasks': '1', origin: 'https://evil.example' } });
  expect(cross.status()).toBe(403);
});

test('signed out: the sign-in page; the live site refuses a staging test session', async ({ browser }) => {
  test.skip(!STAGING, 'locally DEV_EMAIL signs everyone in; this runs against staging');
  const anon = await pwRequest.newContext({ baseURL: BASE, ...proxy });
  const page = await anon.get('/my', { maxRedirects: 0 });
  expect(page.status()).toBe(302);
  expect(page.headers().location).toMatch(/^https:\/\/auth\.overyondrdev\.com\/login/);
  expect((await anon.get('/api/me')).status()).toBe(401);
  void browser;
});

test('members: a workspace admin can change roles, but sees owners as read-only and is never offered Owner', async ({ browser }) => {
  const page = await pageAs(browser, P.manager);
  const me = await req(page).get('/api/me');
  const ws = me.workspaces[0].id;
  await page.goto(`/w/${ws}/members`);
  await settle(page);
  const selects = page.locator('select[data-role]');
  expect(await selects.count()).toBeGreaterThan(0);
  for (const s of await selects.all()) await expect(s.locator('option[value="owner"]')).toHaveCount(0);
  // Owners (Olive, Lee) show as a plain role here.
  await expect(page.locator(`select[data-role="${P.owner}"]`)).toHaveCount(0);
  // A role change the admin may make goes through.
  const errors = [];
  page.on('response', (r) => { if (r.url().includes('/members') && r.status() >= 400) errors.push(r.status()); });
  await page.locator(`select[data-role="${P.member}"]`).selectOption('guest');
  await expect.poll(async () => (await req(page).get(`/api/workspaces/${ws}`)).members.find((m) => m.email === P.member).role).toBe('guest');
  expect(errors).toEqual([]);
});
