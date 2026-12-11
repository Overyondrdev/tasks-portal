// Installable app: the manifest, icons and service worker; the worker never serves API data from its cache.
import { test, expect } from '@playwright/test';
import { BASE, P, pageAs, proxy, settle } from './helpers.mjs';

test('manifest, icons and service worker are served; the app shell registers the worker', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, ...proxy });
  const m = await (await context.request.get('/manifest.webmanifest')).json();
  expect(m.display).toBe('standalone');
  expect(m.icons.some((i) => i.purpose === 'maskable')).toBeTruthy();
  for (const i of m.icons) expect((await context.request.get(i.src)).status()).toBe(200);
  const sw = await (await context.request.get('/sw.js')).text();
  for (const p of ['/api/', '/files/', '/__staging']) expect(sw).toContain(`'${p}'`);
  await context.close();

  const page = await pageAs(browser, P.member, { serviceWorkers: 'allow' });
  await page.goto('/my');
  await settle(page);
  await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/')))).toBeTruthy();
  await page.goto('/help');
  await settle(page);
  await expect(page.locator('.install-card').first()).toContainText('desktop');
});
