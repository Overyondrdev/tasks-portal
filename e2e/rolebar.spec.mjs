// The staging role bar and walkthrough (src/staging-roles.js), at 375 and 1280: an owner switches the whole app to each
// account type's fictional person and back, the walkthrough's steps land on the right screen, Reset the demo works; and
// the live site answers 404 for all of it. Locally DEV_EMAIL (Olive Owner) is the owner; on staging the tests stand in
// for an owner with the CI key (`as_owner`). E2E_SHOTS=<dir> saves screenshots at 2x.
import { expect, request as pwRequest, test } from '@playwright/test';
import { LAYOUT_DEFAULTS, layoutProblems } from './layout.mjs';
import { BASE, KEY, P, proxy, reset, settle, STAGING } from './helpers.mjs';
import { TEST_PEOPLE } from '../src/test-people.js';

const SHOTS = process.env.E2E_SHOTS || '';
const CARDS = `${LAYOUT_DEFAULTS.cards}, .card-task, .pcard, .ib-item, .mt-row, .cal-chip, .col`;
const ROLES = { lead: 'Marketing lead', designer: 'Designer', copywriter: 'Copywriter', requester: 'Requester', manager: 'Manager' };

test.beforeAll(async () => { await reset(); });

/** A page as the owner of the role bar (Olive Owner: DEV_EMAIL locally, the CI-key stand-in on staging). */
async function ownerPage(browser, width) {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width, height: width < 700 ? 820 : 900 }, deviceScaleFactor: 2, serviceWorkers: 'block', ...proxy });
  await context.addInitScript((emails) => { try { for (const e of emails) localStorage.setItem(`tour.done.${e}`, 'true'); } catch { /* ignore */ } }, Object.values(TEST_PEOPLE).map((p) => p.email));
  await context.route(/https:\/\/(staging-)?feedback\.overyondrdev\.com\/.*/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  await context.route(/https:\/\/auth\.overyondrdev\.com\/people-picker\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  if (STAGING) {
    const res = await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as_owner: true } });
    expect(res.status(), 'owner stand-in').toBe(200);
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
async function clean(page, name) {
  const problems = await layoutProblems(page, { cards: CARDS });
  expect(problems, `${name}: ${problems.join('; ')}`).toEqual([]);
}
const bar = (page) => page.locator('.stg-rolebar');
const phone = (page) => page.viewportSize().width <= 640;
/** Switch role: the buttons on a desktop, the compact "View as" menu on a phone. */
async function switchTo(page, label) {
  if (phone(page)) {
    const sel = bar(page).getByRole('combobox', { name: 'View as' });
    const value = label === 'Back to me' ? 'me' : Object.entries(ROLES).find(([, l]) => l === label)[0];
    await Promise.all([page.waitForNavigation(), sel.selectOption(value)]);
  } else await Promise.all([page.waitForNavigation(), bar(page).getByRole('button', { name: label, exact: true }).click()]);
  await settle(page);
}
/** Who the bar says you are viewing as (the sentence on a desktop, the menu's choice on a phone). */
async function expectViewing(page, text) {
  if (phone(page)) await expect(bar(page).getByRole('combobox', { name: 'View as' }).locator('option:checked')).toContainText(text);
  else await expect(bar(page).locator('.rb-now')).toContainText(text);
}

for (const width of [1280, 375]) {
  test(`role bar: every account type and back, at ${width}px`, async ({ browser }) => {
    test.setTimeout(150_000);
    const page = await ownerPage(browser, width);
    await page.goto('/my');
    await settle(page);
    await expect(bar(page)).toBeVisible();
    await expectViewing(page, 'yourself');
    if (phone(page)) for (const label of Object.values(ROLES)) await expect(bar(page).getByRole('combobox', { name: 'View as' }).locator('option', { hasText: label })).toHaveCount(1);
    else for (const label of Object.values(ROLES)) await expect(bar(page).getByRole('button', { name: label, exact: true })).toBeVisible();
    await expect(bar(page).getByRole('button', { name: 'Back to me' })).toHaveCount(0);
    await shot(page, `rolebar-owner-${width}`);
    await clean(page, `owner at ${width}`);

    // Designer: Dana's My Tasks, then her design task with the library draft.
    await switchTo(page, 'Designer');
    if (phone(page)) await expectViewing(page, 'Designer');
    else {
      await expectViewing(page, TEST_PEOPLE.designer.name);
      await expect(bar(page).getByRole('button', { name: 'Designer', exact: true })).toHaveAttribute('aria-pressed', 'true');
    }
    const me = await (await page.request.get('/api/me')).json();
    expect(me.email).toBe(P.designer);
    await shot(page, `designer-my-tasks-${width}`);
    await clean(page, `designer at ${width}`);

    // Manager: Portfolio and Workload (Dana over capacity).
    await switchTo(page, 'Manager');
    await page.goto('/portfolio');
    await settle(page);
    await expect(page.getByText('Off track').first()).toBeVisible();
    await shot(page, `manager-portfolio-${width}`);
    await clean(page, `portfolio at ${width}`);
    await page.goto('/workload');
    await settle(page);
    await expect(page.getByText(TEST_PEOPLE.designer.name).first()).toBeVisible();
    await shot(page, `manager-workload-${width}`);
    await clean(page, `workload at ${width}`);

    // Requester: the project from his request (view only), with the brief.
    await switchTo(page, 'Requester');
    const flows = await page.request.get('/__staging/flows');
    const html = await flows.text();
    const boothPath = (/name="to" value="(\/p\/[\w-]+\/board)"/.exec(html.slice(html.indexOf('id="flow-requester"'))) || [])[1];
    expect(boothPath, 'the walkthrough links the request project').toBeTruthy();
    await page.goto(boothPath);
    await settle(page);
    await expect(page.locator('.int-brief')).toBeVisible();
    await shot(page, `requester-project-${width}`);
    await clean(page, `requester project at ${width}`);

    // Back to me.
    await switchTo(page, 'Back to me');
    await expectViewing(page, 'yourself');
    expect((await (await page.request.get('/api/me')).json()).email).toBe(P.owner);
    await page.context().close();
  });

  test(`walkthrough: steps switch the role and open the screen; Reset the demo, at ${width}px`, async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await ownerPage(browser, width);
    await page.goto('/__staging/flows');
    await expect(page.getByRole('heading', { name: 'Walkthrough: each role’s flow' })).toBeVisible();
    for (const label of Object.values(ROLES)) await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Across the tools/ })).toBeVisible();
    await expect(page.locator('a.step[href^="https://staging-requests.overyondrdev.com"]').first()).toBeVisible();
    await shot(page, `walkthrough-${width}`);
    await clean(page, `walkthrough at ${width}`);

    // Lead, step 2: the late launch's board, as Lee.
    await Promise.all([page.waitForNavigation(), page.locator('#flow-lead').locator('..').locator('button.step').nth(1).click()]);
    await settle(page);
    await expect(page).toHaveURL(/\/p\/[\w-]+\/board/);
    await expectViewing(page, phone(page) ? 'Marketing lead' : TEST_PEOPLE.lead.name);
    await shot(page, `lead-board-${width}`);
    await clean(page, `lead board at ${width}`);

    // Copywriter, step 2: the copy task (custom field, comments), as Casey.
    await page.goto('/__staging/flows');
    await Promise.all([page.waitForNavigation(), page.locator('#flow-copywriter').locator('..').locator('button.step').nth(1).click()]);
    await settle(page);
    await expect(page.locator('#d-title')).toBeVisible();
    await expectViewing(page, phone(page) ? 'Copywriter' : TEST_PEOPLE.copywriter.name);
    await shot(page, `copywriter-task-${width}`);

    if (width === 1280) {
      await page.goto('/__staging/flows');
      await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Reset the demo' }).click()]);
      await expect(page).toHaveURL(/\/__staging\/flows\?reset=7/);
      await expect(page.getByRole('status')).toContainText('7 projects');
    }
    await page.context().close();
  });
}

test('the live site answers 404 for the staging tools', async () => {
  test.skip(!STAGING, 'checks https://tasks.overyondrdev.com: staging runs only');
  const ctx = await pwRequest.newContext({ ...proxy });
  for (const p of ['/__staging/', '/__staging/rolebar.js', '/__staging/roles.json', '/__staging/flows', '/__staging/outbox']) {
    expect((await ctx.get(`https://tasks.overyondrdev.com${p}`, { maxRedirects: 0 })).status(), p).toBe(404);
  }
  for (const p of ['/__staging/act', '/__staging/go', '/__staging/reset-demo', '/__staging/test-login', '/__staging/reset']) {
    expect((await ctx.post(`https://tasks.overyondrdev.com${p}`, { data: {}, maxRedirects: 0 })).status(), p).toBe(404);
  }
  await ctx.dispose();
});
