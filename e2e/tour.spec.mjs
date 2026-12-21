// The Tasks tour (yondr-tour.js; handbook 13 "Tours") and the UI kit's sidebar (rail, peek, pin; handbook 13 "The
// sidebar"), with fresh test people (reset() empties tour_progress): the first visit shows the tour once (step 4 opens
// My tasks, then it comes back); Skip counts as seen; Tour replays it; a new step after a version bump is a mini tour,
// once; the phone bottom card. The sidebar: the rail by default, a peek after resting on it with no layout shift, the
// pin survives a reload, and a project board stays the rail even when pinned. TOUR_SHOTS=dir saves 2x screenshots.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { P, pageAs, projects, reset } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { await reset(); });
const SHOTS = process.env.TOUR_SHOTS;
async function shot(page, name, el) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await (el || page).screenshot({ path: join(SHOTS, `${name}.png`) });
}
const card = (page) => page.locator('.yt-card');
const title = (page) => page.locator('.yt-title');
const BUMP = () => {
  let real;
  Object.defineProperty(window, 'YondrTour', {
    configurable: true,
    get() { return real; },
    set(v) {
      const create = v.create;
      real = { ...v, create: (cfg) => create({ ...cfg, version: cfg.version + 1,
        steps: [...cfg.steps, { id: 'e2e-new', target: '.y-sb-search', title: 'Something new', body: 'A new feature, shown once to people who saw the tour.', since: cfg.version + 1, major: false }] }) };
    },
  });
};
const progress = async (page) => (await (await page.context().request.get('/api/tour?tour=tasks')).json());
const left = (page) => page.evaluate(() => Math.round(document.querySelector('.y-main').getBoundingClientRect().left));

test('first visit: the full tour once; it opens My tasks and comes back; not again after a reload', async ({ browser }) => {
  const page = await pageAs(browser, P.member, { tour: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/inbox');
  await expect(page.getByRole('dialog', { name: 'Your day starts here' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('1 of 5');
  await expect(page.locator('[data-yt-next]')).toBeFocused();
  const ring = await page.locator('.yt-ring').evaluate((e) => getComputedStyle(e).boxShadow);
  expect(ring).toContain('rgb(28, 48, 11)');
  expect(ring).not.toMatch(/218, 255, 107/);
  await shot(page, 'tasks-step1-1280');
  await shot(page, 'tasks-highlight', page.locator('#side'));
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Your own board');
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Drag to move work');
  await shot(page, 'tasks-step3-1280');
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Everything about a task');
  await expect(page).toHaveURL(/\/(my|board)/); // My tasks opens the board by default
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Only what needs you');
  await card(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/inbox/);
  await expect.poll(async () => (await progress(page)).completed_at, { timeout: 10_000 }).toBeTruthy();
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('Skip counts as seen; Tour replays it; a mini tour after a version bump, once', async ({ browser }) => {
  const page = await pageAs(browser, P.maker, { tour: true });
  await page.goto('/my');
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.locator('#side [data-y-id="tour"]').click();
  await expect(page.getByRole('dialog', { name: 'Your day starts here' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await page.context().addInitScript(BUMP);
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'Something new' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('New · 1 of 1');
  await card(page).getByRole('button', { name: 'Got it', exact: true }).click();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBe(2);
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('phone: a bottom card, no sideways scroll', async ({ browser }) => {
  const page = await pageAs(browser, P.designer, { tour: true, viewport: { width: 375, height: 812 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/my');
  await expect(card(page)).toBeVisible();
  const box = await card(page).boundingBox();
  expect(box.y + box.height).toBeGreaterThan(812 - 60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await shot(page, 'tasks-phone-375');
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('the sidebar: the rail by default, a peek with no layout shift, the pin survives a reload, a board stays the rail', async ({ browser }) => {
  const page = await pageAs(browser, P.copywriter, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/my');
  await expect(page.locator('#side [data-nav="my"]')).toBeVisible();
  await expect.poll(() => left(page)).toBe(64);
  await shot(page, 'sidebar-1-rail');
  const delay = await page.evaluate(() => YondrShell.PEEK_DELAY);
  // A quick pass doesn't open it; resting does, over the page.
  await page.mouse.move(600, 400);
  await page.mouse.move(30, 400, { steps: 3 });
  await page.mouse.move(600, 420, { steps: 3 });
  await page.waitForTimeout(delay + 200);
  expect(await page.evaluate(() => document.documentElement.classList.contains('y-peek'))).toBe(false);
  await page.mouse.move(30, 300);
  await page.waitForTimeout(delay + 250);
  expect(await page.evaluate(() => document.documentElement.classList.contains('y-peek'))).toBe(true);
  await expect.poll(() => left(page)).toBe(64); // no layout shift
  await shot(page, 'sidebar-2-peek');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => document.documentElement.classList.contains('y-peek'))).toBe(false);
  // Pin: docked, remembered after a reload.
  await page.mouse.move(600, 400); await page.waitForTimeout(400);
  await page.mouse.move(30, 300); await page.waitForTimeout(delay + 250);
  await page.locator('#side .y-sb-pin').click();
  await expect(page.locator('#side .y-sb-pin')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(350); // the docked layout eases in
  await expect.poll(() => left(page)).toBe(248);
  await page.reload();
  await expect(page.locator('#side [data-nav="my"]')).toBeVisible();
  await expect.poll(() => left(page)).toBe(248);
  await shot(page, 'sidebar-3-pinned');
  // A project board is a wide canvas: the rail, even pinned.
  const spring = (await projects(page))['Spring campaign'];
  await page.goto(`/p/${spring.id}/board`);
  await expect(page.locator('[data-drag]').first()).toBeVisible();
  await expect.poll(() => left(page)).toBe(64);
  await shot(page, 'sidebar-4-board-rail');
  await page.goto('/my');
  await expect(page.locator('#side [data-nav="my"]')).toBeVisible();
  await expect.poll(() => left(page)).toBe(248);
  await page.keyboard.press('[');
  await page.waitForTimeout(350);
  await expect.poll(() => left(page)).toBe(64);
  await page.context().close();
});
