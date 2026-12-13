// End-to-end tests (e2e/README in the main README "Testing"). Locally they start the staging twin on localhost with
// its own local database (`wrangler dev --env staging --local`, DEV_EMAIL given on the command line, never stored).
// E2E_TARGET=staging runs them against https://staging-tasks.overyondrdev.com with a CI key instead.
// Traces and videos are off: they would record sessions.
import { defineConfig } from '@playwright/test';
import { BASE, STAGING } from './helpers.mjs';

// The local twin's port follows E2E_URL (default 8787), so two checkouts can test side by side.
const PORT = new URL(BASE).port || '8787';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  use: {
    baseURL: BASE,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    viewport: { width: 1280, height: 900 },
    // E2E_CHROME=/path/to/chrome uses an installed Chrome instead of Playwright's download (e.g. a Claude cloud session).
    ...(process.env.E2E_CHROME ? { launchOptions: { executablePath: process.env.E2E_CHROME } } : {}),
  },
  ...(STAGING ? {} : {
    webServer: {
      command: `npx wrangler dev --env staging --local --port ${PORT} --local-upstream localhost:${PORT} --var DEV_EMAIL:olive.owner@overyondr.com`,
      url: `http://localhost:${PORT}/robots.txt`,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  }),
});
