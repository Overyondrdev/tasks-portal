// Shared by the end-to-end tests. Two targets:
//   local (default)   http://localhost:8787: the staging twin on your machine (`npm run dev`, started for you by the
//                     Playwright config), with its local database. DEV_EMAIL signs you in; a dev_as cookie acts as each
//                     fictional person. No key needed.
//   staging           E2E_TARGET=staging STAGING_TEST_SESSION_KEY=… npm run e2e:staging: https://staging-tasks…, test
//                     sign-in with the CI key. Never the live site: these tests reset the database they run against.
// People come from src/test-people.js (fictional).
import { expect, request as pwRequest } from '@playwright/test';
import { TEST_PEOPLE } from '../src/test-people.js';

export const STAGING = process.env.E2E_TARGET === 'staging';
export const BASE = (process.env.E2E_URL || (STAGING ? 'https://staging-tasks.overyondrdev.com' : 'http://localhost:8787')).replace(/\/+$/, '');
if (STAGING && !/^https:\/\/staging-[\w-]+\.overyondrdev\.com$/.test(BASE)) throw new Error(`e2e: ${BASE} is not a staging host`);
if (!STAGING && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error(`e2e: ${BASE} is not local; use E2E_TARGET=staging`);
export const KEY = process.env.STAGING_TEST_SESSION_KEY || '';
if (STAGING && !KEY) throw new Error('e2e: set STAGING_TEST_SESSION_KEY (a staging CI key; README "Staging")');

export const P = Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email]));
export const proxy = STAGING && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
export const CSRF = { 'x-yondr-tasks': '1', origin: BASE };
const keyHeader = STAGING ? { 'x-staging-key': KEY } : {};

/** Empty the TESTS' database (never the demo people review; src/staging.js scopedEnv) and load the sample workspace. */
export async function reset() {
  const ctx = await pwRequest.newContext({ baseURL: BASE, ...proxy });
  const res = await ctx.post('/__staging/reset', { headers: keyHeader, data: {} });
  expect(res.status(), 'staging reset').toBe(200);
  const out = await res.json();
  await ctx.dispose();
  return out;
}

/**
 * Sign a browser context in as a test person. On staging the session works in the TESTS' database (the CI key decides;
 * src/staging.js scopedEnv); `{ demo: true }` signs in to the demo instead (the cross-tool test only, E2E_DEMO=1).
 */
export async function signInAs(context, email, { demo = false } = {}) {
  await context.clearCookies();
  if (STAGING) {
    const res = await context.request.post('/__staging/test-login', { headers: { ...keyHeader, ...(demo ? { 'x-staging-scope': 'demo' } : {}) }, data: { as: email } });
    expect(res.status(), `test sign-in as ${email}`).toBe(200);
  } else {
    await context.addCookies([{ name: 'dev_as', value: email, url: BASE }]);
  }
}

/**
 * A new page signed in as this person. The feedback widget and the people picker (other sites) are answered here, so
 * these tests depend only on this app. `tour`: show the first-visit tour (off by default).
 */
export async function pageAs(browser, email, { viewport = { width: 1280, height: 900 }, tour = false, ...opts } = {}) {
  const context = await browser.newContext({ baseURL: BASE, viewport, serviceWorkers: 'block', ...proxy, ...opts });
  if (!tour) await context.addInitScript((e) => { try { localStorage.setItem(`tour.done.${e}`, 'true'); } catch { /* ignore */ } }, email);
  await context.route(/https:\/\/(staging-)?feedback\.overyondrdev\.com\/.*/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  await context.route(/https:\/\/auth\.overyondrdev\.com\/people-picker\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  // The avatars' photos and directory names (yondr-avatar.js) answer signed-out here, as on staging: initials for all.
  await context.route(/https:\/\/auth\.overyondrdev\.com\/api\/people/, (r) => r.fulfill({ status: 401, contentType: 'application/json', headers: { 'access-control-allow-origin': BASE, 'access-control-allow-credentials': 'true' }, body: '{"error":"Sign in"}' }));
  await signInAs(context, email);
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  return page;
}

/** API calls through the page's own cookies (CSRF header on changes). */
export const req = (page) => {
  const r = page.context().request;
  const j = async (res) => { expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy(); return res.json(); };
  return {
    get: async (path) => j(await r.get(path)),
    post: async (path, data) => j(await r.post(path, { data, headers: CSRF })),
    patch: async (path, data) => j(await r.patch(path, { data, headers: CSRF })),
    raw: r,
  };
};

/** The sample workspace's projects by name. */
export async function projects(page) {
  const me = await req(page).get('/api/me');
  const ws = await req(page).get(`/api/workspaces/${me.workspaces[0].id}`);
  return Object.fromEntries(ws.projects.map((p) => [p.name, p]));
}

/** Wait until the app has drawn the page (no spinner, the page title focused or present). */
export async function settle(page) {
  await expect(page.locator('#main .boot')).toHaveCount(0);
  await expect(page.locator('#main .skel')).toHaveCount(0); // the data has arrived (pages first draw a skeleton)
  await expect(page.locator('#page-title')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** The element's box, asked again if the list was re-drawn at that moment (a save or a poll redraws it). */
async function boxOf(page, locator) {
  for (let i = 0; i < 30; i++) {
    const b = await locator.boundingBox().catch(() => null);
    if (b) return b;
    await page.waitForTimeout(100);
  }
  throw new Error(`no box for ${locator}`);
}

/** Drag with a real mouse, in small steps (the app's pointer drag starts after a few pixels). */
export async function mouseDrag(page, from, to, { steps = 12 } = {}) {
  await from.waitFor({ state: 'visible' });
  await to.waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle').catch(() => {}); // let saves and their re-render finish first
  const a = await boxOf(page, from);
  const b = await boxOf(page, to);
  await page.mouse.move(a.x + a.width / 2, a.y + Math.min(20, a.height / 2));
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 8, a.y + 24, { steps: 2 });
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(30, b.height / 2), { steps });
  // Lifting a card can move what is below it (its slot closes, drop hints open): aim again at where the target is now.
  await page.waitForTimeout(150);
  const c = await boxOf(page, to);
  await page.mouse.move(c.x + c.width / 2, c.y + Math.min(30, c.height / 2), { steps: 3 });
  await page.waitForTimeout(150);
  await page.mouse.up();
}

/** Drag with a finger: press and hold, then move (Chrome's touch events through the DevTools protocol). */
export async function touchDrag(page, from, to) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const pt = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
  const ax = a.x + a.width / 2; const ay = a.y + 16;
  const bx = b.x + b.width / 2; const by = b.y + Math.min(30, b.height / 2);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(ax, ay) });
  await page.waitForTimeout(400); // press and hold
  for (let i = 1; i <= 12; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(ax + ((bx - ax) * i) / 12, ay + ((by - ay) * i) / 12) });
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
