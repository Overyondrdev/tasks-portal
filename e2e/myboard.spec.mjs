// My board: everyone's own private board. Made on the first visit; drag cards (mouse and keyboard; Done = done); nobody
// else can open it, not even an app owner; My Tasks lists its cards (a setting); a card can move into a project.
import { test, expect, request as pwRequest } from '@playwright/test';
import { BASE, mouseDrag, P, pageAs, projects, proxy, req, reset, settle, STAGING, KEY } from './helpers.mjs';

const column = (page, name) => page.locator('section.col', { has: page.getByRole('heading', { name, exact: true }) });
const card = (page, title) => page.locator('.card-task', { has: page.getByRole('heading', { name: title, exact: true }) });

/** Empty the tests' database without the sample workspace, so nobody has a board yet. */
async function resetEmpty() {
  const ctx = await pwRequest.newContext({ baseURL: BASE, ...proxy });
  const res = await ctx.post('/__staging/reset', { headers: STAGING ? { 'x-staging-key': KEY } : {}, data: { sample: false } });
  expect(res.status(), 'staging reset').toBe(200);
  await ctx.dispose();
}

test('first visit: the board is made, with To do, Doing and Done, and stays the same board', async ({ browser }) => {
  await resetEmpty();
  const page = await pageAs(browser, P.maker);
  await page.goto('/board');
  await settle(page);
  await expect(page.locator('#page-title')).toHaveText('My board');
  await expect(page.getByText('Only you can see this board')).toBeVisible();
  await expect(page.locator('section.col .col-head h2')).toHaveText(['To do', 'Doing', 'Done']);
  await expect(page.locator('#side a[data-nav="board"]')).toHaveAttribute('aria-current', 'page');
  const a = await req(page).get('/api/board');
  const b = await req(page).get('/api/board');
  expect(b.project.id).toBe(a.project.id);
  // Quick add on the board's column, then rename a column from its menu.
  // A column's "+ Add task" opens the full New task dialog in that column (owner, 21 Dec 2026).
  await column(page, 'To do').getByRole('button', { name: /Add task/ }).click();
  await expect(page.locator('#qd-section')).toHaveValue(await column(page, 'To do').locator('[data-col-new]').getAttribute('data-col-new'));
  await page.locator('#qd-title').fill('Water the office plants');
  await page.keyboard.press('Enter');
  await expect(card(page, 'Water the office plants')).toBeVisible();
  await page.getByRole('button', { name: 'Column actions: Doing' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.locator('dialog[open] input').fill('In progress');
  await page.locator('dialog[open]').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('section.col .col-head h2')).toHaveText(['To do', 'In progress', 'Done']);
  await page.context().close();
});

test('drag on the board: to Done is done (mouse), and the keyboard moves a card too', async ({ browser }) => {
  await reset();
  const page = await pageAs(browser, P.member);
  await page.goto('/board');
  await settle(page);
  await mouseDrag(page, card(page, 'Outline the January newsletter'), column(page, 'Done').locator('.col-body'));
  await expect(column(page, 'Done').locator('.card-task.done', { hasText: 'Outline the January newsletter' })).toBeVisible();
  await expect.poll(async () => (await req(page).get('/api/board')).tasks.find((t) => t.title === 'Outline the January newsletter').completed_at).not.toBeNull();
  // Keyboard: Space, arrow right, Space.
  const c = card(page, 'Collect quotes for the case study');
  await c.focus();
  await page.keyboard.press('Space');
  await expect(c).toHaveClass(/lifted/);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(column(page, 'Doing').locator('.card-task', { hasText: 'Collect quotes for the case study' })).toBeVisible();
  await expect.poll(async () => {
    const d = await req(page).get('/api/board');
    const t = d.tasks.find((x) => x.title === 'Collect quotes for the case study');
    return d.sections.find((s) => s.id === t.section_id).name;
  }).toBe('Doing');
  await page.context().close();
});

test('privacy: the app owner (and a workspace admin) can’t open someone else’s board or its cards', async ({ browser }) => {
  await reset();
  const mo = await pageAs(browser, P.member);
  const board = await req(mo).get('/api/board');
  const t = board.tasks[0];
  await mo.context().close();
  for (const who of [P.owner, P.admin]) {
    const page = await pageAs(browser, who);
    expect((await page.context().request.get(`/api/projects/${board.project.id}`)).status()).toBe(404);
    expect((await page.context().request.get(`/api/tasks/${t.id}`)).status()).toBe(404);
    expect((await page.context().request.post(`/api/tasks/${t.id}/comments`, { data: { body: 'hi' }, headers: { 'x-yondr-tasks': '1', origin: BASE } })).status()).toBe(404);
    const found = await req(page).get(`/api/search?q=${encodeURIComponent(t.title)}`);
    expect(found.tasks.some((x) => x.id === t.id)).toBe(false);
    await page.goto(`/p/${board.project.id}/board`);
    await expect(page.locator('#page-title')).toHaveText('This isn’t here any more');
    await page.goto(`/t/${t.id}`);
    await expect(page.getByText('That task doesn’t exist, or you can’t open it.')).toBeVisible();
    // Their own board is theirs: a different one.
    expect((await req(page).get('/api/board')).project.id).not.toBe(board.project.id);
    await page.context().close();
  }
});

test('My Tasks lists the board’s cards, tagged My board (a setting, on by default)', async ({ browser }) => {
  await reset();
  const page = await pageAs(browser, P.member);
  await page.addInitScript(() => localStorage.setItem('tasks.myView', '"list"')); // My tasks opens the board unless List was chosen
  await page.goto('/my');
  await settle(page);
  const row = page.locator('.mt-row', { hasText: 'Outline the January newsletter' });
  await expect(row).toBeVisible();
  await expect(row.locator('.proj-chip.mine')).toHaveText('My board');
  await expect(page.locator('.mt-upcoming .mt-row', { hasText: 'Outline the January newsletter' })).toBeVisible();
  // Ticking it off in My Tasks moves it to Done on the board.
  await row.locator('[data-complete]').click();
  await expect.poll(async () => {
    const d = await req(page).get('/api/board');
    const x = d.tasks.find((y) => y.title === 'Outline the January newsletter');
    return d.sections.find((s) => s.id === x.section_id).name;
  }).toBe('Done');
  // The tag leads to the board.
  await page.locator('.mt-row .proj-chip.mine').first().click();
  await expect(page).toHaveURL(/\/board$/);
  // Turned off (board menu): My Tasks no longer lists them.
  await page.getByRole('button', { name: 'Board actions' }).click();
  await page.getByRole('menuitem', { name: 'Stop listing these in My Tasks' }).click();
  await expect(page.getByText('My Tasks no longer lists your board’s tasks.')).toBeVisible(); // saved
  await page.goto('/my');
  await settle(page);
  await expect(page.locator('.mt-row', { hasText: 'Collect quotes for the case study' })).toHaveCount(0);
  await req(page).raw.put('/api/prefs', { data: { board_in_my_tasks: true }, headers: { 'x-yondr-tasks': '1', origin: BASE } });
  await page.context().close();
});

test('move a card into a project: it becomes a project task, still on My work under its project', async ({ browser }) => {
  await reset();
  const page = await pageAs(browser, P.member);
  const spring = (await projects(page))['Spring campaign'];
  await page.goto('/board');
  await settle(page);
  await card(page, 'Collect quotes for the case study').click();
  await expect(page.locator('.pane .pane-title')).toHaveValue('Collect quotes for the case study');
  await page.getByRole('button', { name: 'More task actions' }).click();
  await page.getByRole('menuitem', { name: 'Move to a project…' }).click();
  await page.locator('#mv-proj').selectOption(spring.id);
  await page.locator('dialog[open]').getByRole('button', { name: 'Move' }).click();
  await expect(page.getByText('Moved to Spring campaign.')).toBeVisible();
  // Still assigned to me, so it stays on my board, now naming its project (My work, owner 21 Dec 2026).
  await expect(card(page, 'Collect quotes for the case study').locator('.ct-proj')).toContainText('Spring campaign');
  const d = await req(page).get(`/api/projects/${spring.id}`);
  expect(d.tasks.some((t) => t.title === 'Collect quotes for the case study')).toBe(true);
  // A project task can't go onto the board.
  const pt = d.tasks.find((t) => t.title === 'Write the copy');
  const b = await req(page).get('/api/board');
  expect((await page.context().request.post(`/api/tasks/${pt.id}/move`, { data: { project_id: b.project.id }, headers: { 'x-yondr-tasks': '1', origin: BASE } })).status()).toBe(400);
  await page.context().close();
});
