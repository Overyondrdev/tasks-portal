// Layout check on every main page at phone, tablet and desktop widths (e2e/layout.mjs, the byte-identical copy of the
// platform's helper): no horizontal scroll, no text over previews, no clipped headings/labels/buttons, nothing
// important under the feedback tab, nothing spilling out of cards or board columns.
import { test, expect } from '@playwright/test';
import { LAYOUT_DEFAULTS, layoutProblems } from './layout.mjs';
import { P, pageAs, projects, req, reset, settle } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });
const WIDTHS = [375, 768, 1280, 1440];
const CARDS = `${LAYOUT_DEFAULTS.cards}, .card-task, .pcard, .ib-item, .mt-row, .cal-chip, .col`;

for (const width of WIDTHS) {
  test(`layout is clean at ${width}px`, async ({ browser }) => {
    const page = await pageAs(browser, P.owner, { viewport: { width, height: width < 700 ? 820 : 900 } });
    const pr = await projects(page);
    const spring = pr['Spring campaign'];
    const task = (await req(page).get(`/api/projects/${spring.id}`)).tasks.find((t) => t.title === 'Write the copy');
    const me = await req(page).get('/api/me');
    const pages = [
      ['My Tasks', '/my'], ['Inbox', '/inbox'], ['board', `/p/${spring.id}/board`], ['list', `/p/${spring.id}/list`],
      ['calendar', `/p/${spring.id}/calendar`], ['timeline', `/p/${spring.id}/timeline`], ['task', `/p/${spring.id}/board?task=${task.id}`],
      ['workspace', `/w/${me.workspaces[0].id}`], ['members', `/w/${me.workspaces[0].id}/members`], ['settings', '/settings'], ['help', '/help'],
      ['due this week', '/tasks?assignee=me&due=week'], ['My board', '/board'], ['workload', '/workload'], ['content calendar', '/calendar'],
      ['portfolio', '/portfolio'],
    ];
    const found = [];
    for (const [name, path] of pages) {
      await page.goto(path);
      await settle(page);
      if (path.includes('task=')) await expect(page.locator('#d-title')).toBeVisible();
      for (const p of await layoutProblems(page, { cards: CARDS })) found.push(`${name}: ${p}`);
    }
    expect(found, found.join('\n')).toEqual([]);
  });
}
