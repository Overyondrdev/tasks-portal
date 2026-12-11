// Phase 2, clicked through in a real browser: the workload view (drag, and the keyboard), the content calendar
// (filters, colour, list, keyboard reschedule), an automation switched on and firing, a status update drafted and
// posted (and the Portfolio), bulk edit and Undo, a custom field column and filter, desktop notifications opt-in, and
// the layout of every new page at 375, 768 and 1280 px. Screenshots (2x) go to E2E_SHOTS when it is set.
import { test, expect } from '@playwright/test';
import { LAYOUT_DEFAULTS, layoutProblems } from './layout.mjs';
import { mouseDrag, P, pageAs, projects, req, reset, settle, STAGING } from './helpers.mjs';

const SHOTS = process.env.E2E_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const CARDS = `${LAYOUT_DEFAULTS.cards}, .card-task, .pcard, .ib-item, .mt-row, .cal-chip, .col, .wl-row, .wl-task, .pf-row, .su-item, .rule`;

test.beforeAll(async () => { await reset(); });

const taskBy = async (page, projectId, title) => (await req(page).get(`/api/projects/${projectId}`)).tasks.find((t) => t.title === title);

test('workload: bars per person and week; drag a task to someone with room; the keyboard does it too', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 2 });
  const spring = (await projects(page))['Spring campaign'];
  await page.goto('/workload');
  await settle(page);
  await expect(page.locator('.wl-row')).toHaveCount(8); // the workspace's members; the guest isn't part of the team view
  const mo = page.locator('.wl-row', { hasText: 'Mo Member' });
  const mae = page.locator('.wl-row', { hasText: 'Mae Maker' });
  await expect(page.locator('.wl-row .wl-over').first()).toBeVisible(); // someone is over capacity this week (Dana; Mae too early in the week: her dates are relative to today)
  if (await mo.getByRole('button', { name: 'Show tasks' }).count()) await mo.getByRole('button', { name: 'Show tasks' }).click();
  if (await mae.getByRole('button', { name: 'Show tasks' }).count()) await mae.getByRole('button', { name: 'Show tasks' }).click();
  await shot(page, 'workload-1280');
  // Drag Mae's "Design the creative" to Mo, same week.
  const design = mae.locator('.wl-task', { hasText: 'Design the creative' });
  const moWeek = mo.locator('.wl-tasks').first();
  await design.scrollIntoViewIfNeeded();
  await mouseDrag(page, design, moWeek);
  await expect(page).toHaveURL(/\/workload/);
  await expect.poll(async () => (await taskBy(page, spring.id, 'Design the creative')).assignee).toBe(P.member);
  await expect(page.locator('.toast').filter({ hasText: 'Mo Member' })).toBeVisible();
  // Keyboard: Space, an arrow (left/right = another week, up/down = another person), Space.
  await settle(page);
  const chip = page.locator('.wl-row', { hasText: 'Mo Member' }).locator('.wl-task', { hasText: 'Design the creative' });
  const before = (await taskBy(page, spring.id, 'Design the creative')).due_date;
  await chip.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight'); // next week
  await page.keyboard.press('Space');
  await expect.poll(async () => (await taskBy(page, spring.id, 'Design the creative')).due_date).not.toBe(before);
  await expect(page).toHaveURL(/\/workload/);
  // The "Move to" menu (no drag needed), with the keyboard.
  await settle(page);
  const again = page.locator('.wl-row', { hasText: 'Mo Member' }).locator('.wl-task', { hasText: 'Design the creative' }).first(); // Dana has tasks of that name too
  await again.getByRole('button', { name: /Move “Design the creative” to someone else/ }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: /Mae Maker/ }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await taskBy(page, spring.id, 'Design the creative')).assignee).toBe(P.maker);
  // Filters live in the URL.
  await page.getByLabel('Vertical').selectOption('commercial');
  await expect(page).toHaveURL(/vertical=commercial/);
  await expect(page.getByLabel('Team')).toBeVisible();
});

for (const [who, width] of [['owner', 1280], ['owner', 375], ['manager', 1280], ['manager', 375]]) {
  test(`workload: Show tasks / Hide tasks toggles both ways, every time (${who}, ${width} px)`, async ({ browser }) => {
    const page = await pageAs(browser, P[who], { viewport: { width, height: 900 } });
    await page.goto('/workload');
    await settle(page);
    // A row over capacity starts open; another starts closed. Each must toggle again and again (it once worked only once).
    const rows = page.locator('.wl-row');
    await expect(rows.first()).toBeVisible();
    const n = await rows.count();
    let checked = 0;
    for (let i = 0; i < n && checked < 2; i++) {
      const row = rows.nth(i);
      const btn = row.locator('[data-toggle]');
      const name = (await row.locator('.wl-name b').innerText()).trim();
      for (let round = 0; round < 3; round++) {
        const open = (await btn.getAttribute('aria-expanded')) === 'true';
        await expect(btn).toHaveText(open ? 'Hide tasks' : 'Show tasks');
        if (open) await expect(row.locator('.wl-tasks.closed')).toHaveCount(0); else await expect(row.locator('.wl-tasks:not(.closed)')).toHaveCount(0);
        await btn.click();
        const row2 = page.locator('.wl-row', { has: page.locator('.wl-name b', { hasText: name }) }).first();
        const btn2 = row2.locator('[data-toggle]');
        await expect(btn2).toHaveAttribute('aria-expanded', open ? 'false' : 'true');
        await expect(btn2).toHaveText(open ? 'Show tasks' : 'Hide tasks');
        await expect(btn2).toBeFocused();
        if (open) await expect(row2.locator('.wl-task')).toHaveCount(0);
        else await expect(row2.locator('.wl-tasks.closed')).toHaveCount(0);
      }
      // Leave it as it was found, so the next run starts the same.
      await page.locator('.wl-row', { has: page.locator('.wl-name b', { hasText: name }) }).first().locator('[data-toggle]').click();
      checked++;
    }
    expect(checked).toBe(2);
    // Opened rows show their tasks (when they have any this month).
    const anyOpen = page.locator('.wl-row').filter({ has: page.locator('[data-toggle][aria-expanded="true"]') }).first();
    if (await anyOpen.count()) await expect(anyOpen.locator('.wl-tasks:not(.closed)').first()).toBeVisible();
  });
}

test('content calendar: filters, colour by channel, list view, keyboard reschedule of a go-live date', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { deviceScaleFactor: 2 });
  const content = (await projects(page))['Content calendar'];
  const news = await taskBy(page, content.id, 'Monthly newsletter');
  await page.goto(`/calendar?cal=month&d=${news.publish_date}`);
  await settle(page);
  await expect(page.locator('.cal-chip.live', { hasText: 'Monthly newsletter' })).toBeVisible();
  await page.getByLabel('Channel').selectOption('email');
  await expect(page).toHaveURL(/channel=email/);
  await expect(page.locator('.cal-chip', { hasText: 'Weekly social round-up' })).toHaveCount(0);
  await page.getByRole('link', { name: 'By channel' }).click();
  await expect(page.locator('.legend')).toContainText('Email');
  await shot(page, 'calendar-1280');
  // Move the newsletter's go-live a day later with the keyboard.
  const chip = page.locator('.cal-chip.live', { hasText: 'Monthly newsletter' });
  await chip.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect.poll(async () => (await taskBy(page, content.id, 'Monthly newsletter')).publish_date).not.toBe(news.publish_date);
  await page.getByRole('link', { name: 'List', exact: true }).click();
  await expect(page.locator('.cal-list')).toBeVisible();
  await page.getByRole('link', { name: 'Clear' }).click();
  await expect(page).not.toHaveURL(/channel=/);
});

test('automations: switch a preset on in the dialog; it fires once and the task says so', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { deviceScaleFactor: 2 });
  const spring = (await projects(page))['Spring campaign'];
  await page.goto(`/p/${spring.id}/board`);
  await settle(page);
  await page.getByRole('button', { name: 'Project actions' }).click();
  await page.getByRole('menuitem', { name: 'Automations' }).click();
  const dlg = page.getByRole('dialog', { name: 'Automations' });
  await expect(dlg.getByRole('switch', { name: /give it to the approver/ })).toBeChecked(); // on in the sample
  const sw = dlg.getByRole('switch', { name: /When all subtasks are done/ });
  await sw.check({ force: true });
  await expect(page.locator('.toast').filter({ hasText: 'On.' })).toBeVisible();
  await shot(page, 'automations-1280');
  await dlg.getByRole('button', { name: 'Close' }).click();
  // Finish every subtask of "Write the copy": the parent moves to Review, then the approver (Ari) gets it.
  const copy = await taskBy(page, spring.id, 'Write the copy');
  const subs = (await req(page).get(`/api/tasks/${copy.id}`)).subtasks.filter((s) => !s.completed_at);
  for (const s of subs) await req(page).post(`/api/tasks/${s.id}/complete`, { done: true });
  await expect.poll(async () => { const t = await taskBy(page, spring.id, 'Write the copy'); return `${t.status} ${t.assignee}`; }).toBe(`review ${P.admin}`);
  await page.goto(`/p/${spring.id}/board?task=${copy.id}`);
  await settle(page);
  await page.getByRole('button', { name: 'All activity' }).click();
  await expect(page.locator('.feed-list')).toContainText('done automatically by the rule “When all subtasks are done, move the parent task to Review”');
  await expect(page.locator('.feed-list')).toContainText('give it to the approver');
});

test('status update: draft from this week, edit, post; the Portfolio shows it', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { deviceScaleFactor: 2 });
  const show = (await projects(page))['Trade show: Las Vegas'];
  await page.goto(`/p/${show.id}/updates`);
  await settle(page);
  await page.getByRole('button', { name: 'Draft from this week' }).click();
  const note = page.getByLabel('What’s the news?');
  await expect(note).toHaveValue(/Nothing was marked done this week|Done this week/);
  await expect(page.getByText('Drafted from this week’s activity')).toBeVisible();
  await note.fill(`${await note.inputValue()}\nBooth order confirmed by phone.`);
  await page.locator('.su-opt', { hasText: 'On track' }).click();
  await shot(page, 'updates-1280');
  await page.getByRole('button', { name: 'Post update' }).click();
  await expect(page.locator('.su-item').first()).toContainText('Booth order confirmed');
  await page.goto('/portfolio');
  await settle(page);
  await expect(page.locator('.pf-row', { hasText: 'Trade show: Las Vegas' })).toContainText('On track');
  await shot(page, 'portfolio-1280');
});

test('bulk edit in List: tick, Shift+click a range, change the status, then Undo', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 2 });
  const show = (await projects(page))['Trade show: Las Vegas'];
  await page.goto(`/p/${show.id}/list`);
  await settle(page);
  const before = (await req(page).get(`/api/projects/${show.id}`)).tasks.filter((t) => !t.parent_id);
  await page.getByLabel('Select “Confirm the venue and dates”').check();
  await page.getByLabel('Select “Order the booth and print”').click({ modifiers: ['Shift'] });
  await expect(page.locator('.bulk-count')).toContainText('3 selected');
  await shot(page, 'bulk-1280');
  await page.getByLabel('Status for the selected tasks').selectOption('review');
  await expect(page.locator('.toast').filter({ hasText: 'Status: Review: 3 tasks' })).toBeVisible();
  await expect.poll(async () => (await req(page).get(`/api/projects/${show.id}`)).tasks.filter((t) => t.status === 'review').length).toBe(3);
  await page.locator('.toast').filter({ hasText: 'Status: Review' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await req(page).get(`/api/projects/${show.id}`)).tasks.filter((t) => t.status === 'review').length).toBe(before.filter((t) => t.status === 'review').length);
  await page.keyboard.press('Escape');
  await expect(page.locator('.bulk-bar')).toHaveCount(0);
});

test('custom fields: a List column, edited in place, and a filter under More', async ({ browser }) => {
  const page = await pageAs(browser, P.owner, { viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 2 });
  const spring = (await projects(page))['Spring campaign'];
  await page.goto(`/p/${spring.id}/list`);
  await settle(page);
  await expect(page.locator('.list-head')).toContainText('Stage');
  const landing = await taskBy(page, spring.id, 'Build the landing page');
  await page.locator(`.lrow[data-row="${landing.id}"]`).getByLabel('Stage').selectOption('Final');
  await expect.poll(async () => Object.values((await taskBy(page, spring.id, 'Build the landing page')).fields)).toContain('Final');
  await page.locator('.more-filters summary').click();
  await page.getByLabel('Stage', { exact: true }).first().selectOption('Final');
  await expect(page).toHaveURL(/cf\.\w+=Final/);
  await expect(page.locator('.lrow', { hasText: 'Write the copy' })).toHaveCount(0);
  await expect(page.locator(`.lrow[data-row="${landing.id}"]`)).toBeVisible();
  await shot(page, 'fields-1440');
  // The task panel shows the field, effort, go-live and the linked request.
  const brief = await taskBy(page, spring.id, 'Write the campaign brief');
  await page.goto(`/p/${spring.id}/list?task=${brief.id}`);
  await settle(page);
  await expect(page.locator('.links')).toContainText('Spring campaign brief');
  await expect(page.locator('.links')).toContainText('Approved');
  // Effort isn't set on this task, so it sits behind "Add field" (empty fields stay out of the way).
  await expect(page.getByLabel('Effort')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add field' }).click();
  await page.getByRole('menuitem', { name: 'Effort' }).click();
  await expect(page.getByLabel('Effort')).toBeVisible();
  await expect(page.getByLabel('Effort')).toBeFocused();
  await shot(page, 'task-panel-1440');
});

test('desktop notifications: opt in on this computer (Settings), then a test notification', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { deviceScaleFactor: 2, serviceWorkers: 'allow' });
  await page.context().grantPermissions(['notifications']);
  await page.goto('/settings');
  await settle(page);
  const me = await req(page).get('/api/me');
  const box = page.getByLabel(/Notify me on this computer/);
  if (!me.features.push) { await expect(box).toHaveCount(0); return; } // locally: no VAPID keys, so it isn't offered
  await expect(box).toBeVisible();
  await box.check();
  // Headless Chromium may have no push service; then the page says so and nothing is saved.
  const ok = page.locator('.toast').filter({ hasText: 'Desktop notifications are on' });
  const err = page.locator('.toast.error');
  await expect(ok.or(err)).toBeVisible({ timeout: 30000 });
  await shot(page, 'push-settings-1280');
  if (await err.count()) { await expect(box).not.toBeChecked(); expect((await req(page).get('/api/me')).prefs.push).toBe(false); }
  if (await ok.count()) {
    await page.getByRole('button', { name: 'Send a test notification' }).click();
    await expect(page.locator('.toast').filter({ hasText: /Sent|Nothing was sent/ })).toBeVisible({ timeout: 20000 });
    expect((await req(page).get('/api/push')).browsers).toBe(1);
  }
});

for (const width of [375, 768, 1280]) {
  test(`phase 2 pages: clean layout at ${width}px`, async ({ browser }) => {
    const page = await pageAs(browser, P.owner, { viewport: { width, height: width < 700 ? 820 : 900 }, deviceScaleFactor: 2 });
    const pr = await projects(page);
    const spring = pr['Spring campaign'];
    const pages = [['workload', '/workload'], ['calendar', '/calendar'], ['portfolio', '/portfolio'], ['updates', `/p/${spring.id}/updates`],
      ['timeline', `/p/${spring.id}/timeline`], ['list', `/p/${spring.id}/list`], ['settings', '/settings']];
    const found = [];
    for (const [name, path] of pages) {
      await page.goto(path);
      await settle(page);
      for (const p of await layoutProblems(page, { cards: CARDS })) found.push(`${name}: ${p}`);
      await shot(page, `${name}-${width}`);
    }
    // The bulk bar and the automations dialog at this width.
    await page.goto(`/p/${spring.id}/list`);
    await settle(page);
    // Narrow screens show the tick boxes only after Select (fewer controls at once).
    if (width <= 1100) { await expect(page.locator('.sel-box').first()).toBeHidden(); await page.getByRole('button', { name: 'Select' }).click(); }
    await page.locator('.sel-box').first().check();
    await expect(page.locator('.bulk-bar')).toBeVisible();
    for (const p of await layoutProblems(page, { cards: CARDS })) found.push(`bulk: ${p}`);
    await shot(page, `bulk-${width}`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Project actions' }).click();
    await page.getByRole('menuitem', { name: 'Automations' }).click();
    await expect(page.getByRole('dialog', { name: 'Automations' })).toBeVisible();
    await shot(page, `automations-${width}`);
    expect(found, found.join('\n')).toEqual([]);
  });
}

void STAGING;
