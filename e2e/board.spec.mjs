// The board: drag cards with a mouse and with a finger, and move them with the keyboard alone.
import { test, expect } from '@playwright/test';
import { mouseDrag, P, pageAs, projects, req, reset, settle, touchDrag } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

const column = (page, name) => page.locator('section.col', { has: page.getByRole('heading', { name, exact: true }) });
const card = (page, title) => page.locator('.card-task', { has: page.getByRole('heading', { name: title, exact: true }) });

test('drag a card to another column with the mouse, and reorder within a column', async ({ browser }) => {
  const page = await pageAs(browser, P.member);
  const pr = await projects(page);
  const spring = pr['Spring campaign'];
  await page.goto(`/p/${spring.id}/board`);
  await settle(page);
  await expect(column(page, 'Create').locator('.card-task')).toHaveCount(3);
  await mouseDrag(page, card(page, 'Build the landing page'), column(page, 'Review').locator('.col-body'));
  await expect(column(page, 'Review').locator('.card-task', { hasText: 'Build the landing page' })).toBeVisible();
  await expect(column(page, 'Create').locator('.card-task')).toHaveCount(2);
  // Saved: the server has it in Review.
  await expect.poll(async () => {
    const d = await req(page).get(`/api/projects/${spring.id}`);
    const t = d.tasks.find((x) => x.title === 'Build the landing page');
    return d.sections.find((s) => s.id === t.section_id).name;
  }).toBe('Review');
  // Reorder: drag "Design the creative" above "Write the copy".
  await mouseDrag(page, card(page, 'Design the creative'), card(page, 'Write the copy'), { steps: 8 });
  await expect(column(page, 'Create').locator('.ct-title')).toHaveText(['Design the creative', 'Write the copy']);
  // Saved (wait for the server before reloading).
  await expect.poll(async () => {
    const d = await req(page).get(`/api/projects/${spring.id}`);
    const create = d.sections.find((s) => s.name === 'Create').id;
    return d.tasks.filter((t) => t.section_id === create && !t.parent_id).sort((a, b) => (a.rank < b.rank ? -1 : 1)).map((t) => t.title);
  }).toEqual(['Design the creative', 'Write the copy']);
  await page.reload();
  await settle(page);
  await expect(column(page, 'Create').locator('.ct-title')).toHaveText(['Design the creative', 'Write the copy']);
});

test('keyboard: Space picks a card up, arrows move it, Space drops it, Escape cancels', async ({ browser }) => {
  const page = await pageAs(browser, P.member);
  const spring = (await projects(page))['Spring campaign'];
  await page.goto(`/p/${spring.id}/board`);
  await settle(page);
  const c = card(page, 'Write the copy');
  await c.focus();
  await page.keyboard.press('Space');
  await expect(c).toHaveClass(/lifted/);
  await expect(page.locator('[data-live]')).toContainText('Picked up');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-live]')).toContainText('Review');
  await page.keyboard.press('Space');
  await expect(column(page, 'Review').locator('.card-task', { hasText: 'Write the copy' })).toBeVisible();
  await expect(page.locator('[data-live]')).toContainText('Dropped');
  await expect(card(page, 'Write the copy')).toBeFocused();
  await expect.poll(async () => {
    const d = await req(page).get(`/api/projects/${spring.id}`);
    const t = d.tasks.find((x) => x.title === 'Write the copy');
    return d.sections.find((s) => s.id === t.section_id).name;
  }).toBe('Review');
  // Escape puts it back.
  await card(page, 'Write the copy').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await expect(column(page, 'Review').locator('.card-task', { hasText: 'Write the copy' })).toBeVisible();
  // Enter opens the task.
  await card(page, 'Write the copy').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#task-pane')).toBeVisible();
  await expect(page.locator('#d-title')).toHaveValue('Write the copy');
  await page.keyboard.press('Escape');
  await expect(page.locator('#task-pane')).toHaveCount(0);
});

test('touch: press and hold, then drag, on a phone', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const spring = (await projects(page))['Spring campaign'];
  await page.goto(`/p/${spring.id}/board`);
  await settle(page);
  // Status columns on a small screen: use "Content calendar"? Spring is by section: Plan, Create, …; move within Create.
  const from = card(page, 'Design the creative');
  await from.scrollIntoViewIfNeeded();
  const target = column(page, 'Create').locator('.col-add');
  await touchDrag(page, from, target);
  await expect(column(page, 'Create').locator('.ct-title').last()).toHaveText('Design the creative');
});

test('status board: dropping on Done completes the task', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  const web = (await projects(page))['Website refresh'];
  await page.goto(`/p/${web.id}/board`);
  await settle(page);
  await mouseDrag(page, card(page, 'Page list and navigation'), column(page, 'Done').locator('.col-body'));
  await expect(column(page, 'Done').locator('.card-task.done')).toHaveCount(1);
  await expect.poll(async () => (await req(page).get(`/api/projects/${web.id}`)).tasks.find((t) => t.title === 'Page list and navigation').completed_at).toBeTruthy();
  await expect(page.locator('.toast')).toContainText('done');
});
