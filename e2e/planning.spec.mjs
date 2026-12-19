// The owner's rules of 19 Dec 2026, as people meet them (src/scheduling.js, src/tasks.js shiftDependents,
// src/templates.js). The sample's fictional reporting lines: Olive ← Mira ← (Ari, Mo, Lee); Lee ← (Dana, Casey); Dana ← Mae.
import { test, expect } from '@playwright/test';
import { CSRF, P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });
const plus = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

test('someone else’s task: Mo can’t drag Mae’s bar on the Timeline or change her dates in the panel; the panel says who can', async ({ browser }) => {
  const page = await pageAs(browser, P.member);
  const spring = (await projects(page))['Spring campaign'];
  const t = (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((x) => x.title === 'Design the creative');
  await page.goto(`/p/${spring.id}/timeline`);
  await settle(page);
  const bar = page.locator(`[data-bar="${t.id}"]`);
  await expect(bar).toHaveClass(/locked/);
  await expect(bar).toHaveAttribute('aria-label', /only they or their manager can move it/);
  // A drag does nothing to her dates.
  const box = await bar.boundingBox();
  const day = await page.locator('.tl-d').first().boundingBox();
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 10 + day.width * 3, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect((await req(page).get(`/api/projects/${spring.id}`)).tasks.find((x) => x.id === t.id).due_date).toBe(t.due_date);
  // The click opened the task: its assignee and dates are read-only, with the reason.
  await expect(page.locator('.lock-note')).toContainText('doesn’t report to you');
  await expect(page.locator('#d-due')).toHaveCount(0);
  await expect(page.locator('#d-assignee')).toHaveCount(0);
  // The Worker refuses it too, and says whose manager can.
  const r = await req(page).raw.patch(`/api/tasks/${t.id}`, { data: { due_date: plus(t.due_date, 2) }, headers: CSRF });
  expect(r.status()).toBe(403);
  const body = await r.json();
  expect(body.manager, JSON.stringify(body)).toBe(P.designer);
});

test('ask their manager: Mo’s unassigned video task waits for Dana, who has it in her Inbox and assigns it to Mae', async ({ browser }) => {
  const dana = await pageAs(browser, P.designer);
  await dana.goto('/inbox');
  await settle(dana);
  const row = dana.locator('.ib-item').filter({ hasText: 'Customer story video' }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText('asks you to assign it');
  const content = (await projects(dana))['Content calendar'];
  const video = (await req(dana).get(`/api/projects/${content.id}`)).tasks.find((x) => x.title === 'Customer story video');
  expect(video.assignee || null).toBeNull();
  const done = await req(dana).patch(`/api/tasks/${video.id}`, { assignee: P.maker });
  expect(done.task.assignee).toBe(P.maker);
});

test('dependent dates: moving the first step on the Timeline moves the steps that wait for it, with Undo', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { viewport: { width: 1440, height: 1100 } });
  const me = await req(page).get('/api/me');
  const start = plus(new Date().toISOString().slice(0, 10), -3);
  const p = await req(page).post('/api/projects', { workspace_id: me.workspaces[0].id, name: 'Shift demo', template: 'print', start_date: start });
  const d0 = await req(page).get(`/api/projects/${p.id}`);
  const brief = d0.tasks.find((x) => x.title.startsWith('Write the brief'));
  const copy = d0.tasks.find((x) => x.title === 'Write the copy');
  await page.goto(`/p/${p.id}/timeline?d=${start}`);
  await settle(page);
  const bar = page.locator(`[data-bar="${brief.id}"]`);
  await bar.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.toast').filter({ hasText: 'Also moved' })).toBeVisible({ timeout: 8000 });
  await expect.poll(async () => (await req(page).get(`/api/projects/${p.id}`)).tasks.find((x) => x.id === copy.id).due_date, { timeout: 8000 }).toBe(plus(copy.due_date, 2));
  await page.locator('.toast').filter({ hasText: 'Also moved' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await req(page).get(`/api/projects/${p.id}`)).tasks.find((x) => x.id === copy.id).due_date, { timeout: 8000 }).toBe(copy.due_date);
});

test('templates: Marketing and Product in the workspace; Customize makes our own version to edit; use it planned back from a launch date', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { viewport: { width: 1280, height: 1000 } });
  const me = await req(page).get('/api/me');
  const ws = me.workspaces[0].id;
  await page.goto(`/w/${ws}/templates`);
  await settle(page);
  await expect(page.locator('#tg-marketing')).toHaveText('Marketing');
  await expect(page.locator('#tg-product')).toHaveText('Product');
  const card = page.locator('.tcard').filter({ hasText: 'Product launch' });
  await expect(card.locator('.tpl-prev-bar').first()).toBeVisible();
  await card.getByRole('button', { name: 'Customize' }).click();
  await page.locator('#ask-in').fill('Product launch (Yondr)');
  await page.getByRole('button', { name: 'Make my version' }).click();
  await expect(page).toHaveURL(/\/p\/[a-z0-9]+\/timeline/);
  await expect(page.locator('.tpl-banner')).toContainText('Template · Product');
  // Use it, back from a launch date.
  await page.getByRole('button', { name: 'Use this template' }).click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await dlg.locator('#np-name').fill('Pouch Mini launch');
  await expect(dlg.locator('.tpl:has(input:checked)')).toContainText('Product launch (Yondr)');
  await dlg.locator('#np-end').fill('2027-09-30');
  const tplUrl = page.url();
  await dlg.getByRole('button', { name: 'Create project' }).click();
  await expect.poll(() => page.url()).not.toBe(tplUrl);
  await settle(page);
  const pid = page.url().match(/\/p\/([a-z0-9]+)/)[1];
  const d = await req(page).get(`/api/projects/${pid}`);
  expect(d.project.default_view).toBe('timeline');
  expect(d.tasks.map((t) => t.due_date).filter(Boolean).sort().pop()).toBe('2027-09-30');
  expect(d.deps.length).toBeGreaterThan(8);
});

test('reporting lines: app admins see and edit them in Settings', async ({ browser }) => {
  const page = await pageAs(browser, P.manager);
  await page.goto('/settings');
  await settle(page);
  const card = page.locator('[data-lines]');
  await expect(card).toContainText('Mae Maker');
  await expect(card).toContainText('reports to Dana Designer');
  const mo = await pageAs(browser, P.member);
  await mo.goto('/settings');
  await settle(mo);
  await expect(mo.locator('[data-lines]')).toHaveCount(0);
});

test('content calendar: the colour key is folded; pointing at a task shows its summary; a click opens the panel', async ({ browser }) => {
  const page = await pageAs(browser, P.designer, { viewport: { width: 1440, height: 900 } });
  await page.goto('/calendar');
  await expect(page.locator('details.legend-fold')).not.toHaveAttribute('open', /.*/);
  await expect(page.locator('details.legend-fold .legend')).toBeHidden();
  const chip = page.locator('[data-calbody] .cal-chip[data-open]').first();
  await chip.hover();
  const card = page.locator('#hovercard');
  await expect(card).toBeVisible();
  await expect(card.locator('.hc-title')).not.toBeEmpty();
  await expect(card).toContainText('Click to open');
  await chip.click();
  await expect(card).toBeHidden();
  await expect(page.locator('#task-pane')).toBeVisible();
  await page.context().close();
});
