// List (inline editing, drag the grip), Calendar (drag to reschedule, keyboard too) and Timeline (move a bar).
import { test, expect } from '@playwright/test';
import { mouseDrag, P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

// Dates and assignees are for the person and their managers (src/scheduling.js): each test acts as the manager.
test('list: rename, set a due date and a priority in place; drag the grip to another section', async ({ browser }) => {
  const page = await pageAs(browser, P.designer, { viewport: { width: 1280, height: 1500 } });
  const spring = (await projects(page))['Spring campaign'];
  await page.goto(`/p/${spring.id}/list`);
  await settle(page);
  const id = (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Build the landing page').id;
  const row = page.locator(`.lrow[data-row="${id}"]`);
  const title = row.getByLabel('Task name');
  await title.fill('Build the spring landing page');
  await title.press('Enter');
  await row.getByLabel('Priority').selectOption('high');
  await row.getByLabel('Due date').fill('2027-01-08');
  await row.getByLabel('Due date').blur();
  await expect.poll(async () => {
    const t = (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((x) => x.title === 'Build the spring landing page');
    return t && `${t.priority} ${t.due_date}`;
  }).toBe('high 2027-01-08');
  // Drag the grip into "Launch".
  const launch = page.locator('section.lsec', { has: page.getByRole('heading', { name: 'Launch', exact: true }) }).locator('.lrows');
  await mouseDrag(page, page.getByRole('button', { name: 'Move “Build the spring landing page”' }), launch);
  await expect(launch.locator(`.lrow[data-row="${id}"]`)).toBeVisible();
  await expect.poll(async () => {
    const d = await req(page).get(`/api/projects/${spring.id}`);
    const t = d.tasks.find((x) => x.title === 'Build the spring landing page');
    return d.sections.find((s) => s.id === t.section_id).name;
  }).toBe('Launch');
});

test('calendar: drag a task to another day; the keyboard moves it a day at a time', async ({ browser }) => {
  const page = await pageAs(browser, P.manager);
  const spring = (await projects(page))['Spring campaign'];
  const d0 = (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Review copy and creative').due_date;
  await page.goto(`/p/${spring.id}/calendar?cal=month&d=${d0}`);
  await settle(page);
  const chip = page.locator('.cal-chip', { hasText: 'Review copy and creative' });
  const plus2 = new Date(Date.parse(`${d0}T12:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10);
  const target = page.locator(`[data-drop="${plus2}"]`);
  await mouseDrag(page, chip, target);
  await expect(target.locator('.cal-chip', { hasText: 'Review copy and creative' })).toBeVisible();
  await expect.poll(async () => (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Review copy and creative').due_date).toBe(plus2);
  // Keyboard: one day back.
  await page.locator('.cal-chip', { hasText: 'Review copy and creative' }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  const plus1 = new Date(Date.parse(`${d0}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  await expect.poll(async () => (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Review copy and creative').due_date).toBe(plus1);
});

test('timeline: drag a bar to move the task; arrow keys move it too', async ({ browser }) => {
  const page = await pageAs(browser, P.designer);
  const spring = (await projects(page))['Spring campaign'];
  const before = (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Design the creative');
  await page.goto(`/p/${spring.id}/timeline`);
  await settle(page);
  const bar = page.locator(`[data-bar="${before.id}"]`);
  const box = await bar.boundingBox();
  const day = await page.locator('.tl-d').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + day.width * 3, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  const plus = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  await expect.poll(async () => (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.id === before.id).due_date).toBe(plus(before.due_date, 3));
  await page.locator(`[data-bar="${before.id}"]`).focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.id === before.id).due_date, { timeout: 5000 }).toBe(plus(before.due_date, 2));
});

test('every New project button opens one dialog, and Cancel closes it (no stacked twins)', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  const me = await req(page).get('/api/me');
  for (const path of ['/my', `/w/${me.workspaces[0].id}`]) {
    await page.goto(path);
    await settle(page);
    const buttons = page.locator('[data-new-project]:visible, [data-new]:visible');
    const n = await buttons.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      await buttons.nth(i).click();
      await expect(page.locator('dialog[open]')).toHaveCount(1);
      await page.locator('dialog[open]').getByRole('button', { name: 'Cancel' }).click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);
    }
  }
});

test('after another page, Inbox and Content calendar items still open the task panel', async ({ browser }) => {
  // Regression (owner, 19 Dec 2026): the page element copied between pages kept "already wired", so the next page's
  // clicks did nothing.
  const page = await pageAs(browser, P.designer, { viewport: { width: 1440, height: 900 } });
  for (const [path, item] of [['/inbox', 'button.ib-main[data-open]'], ['/calendar', '[data-calbody] [data-open]']]) {
    await page.goto('/my'); // My Tasks wires the page element first
    await settle(page);
    await page.evaluate((to) => { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')); }, path);
    await page.locator(item).first().click();
    await expect(page.locator('#task-pane')).toBeVisible();
  }
  await page.context().close();
});
