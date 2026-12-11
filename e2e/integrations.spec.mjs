// The integrations end to end, across the staging twins (docs/LINKED-TOOLS.md): a fictional requester submits a request
// in Marketing Requests, the approver approves it, the project appears here with the template, the brief and the files,
// the work progresses, progress shows on the request, a task links an Asset Library asset, the asset's version is
// approved in the library's review (the feedback tool), and the task moves to Done.
//
// Staging only, and only with CI keys for the other twins too:
//   E2E_DEMO=1 E2E_TARGET=staging STAGING_TEST_SESSION_KEY=… STAGING_REQUESTS_KEY=… STAGING_FEEDBACK_KEY=… npm run e2e:staging
// It works in the DEMO (the other twins reach this one over service bindings, which land in the demo), so it is opt-in
// (E2E_DEMO=1), never resets it, and adds one request's project to it. Every other test uses the tests' own database.
// Their fictional people sign in with THEIR twins' test sessions, which this twin, the Asset Library's and the feedback
// tool's twins accept (src/integrations/staging-peers.js). E2E_SHOTS=<dir> also saves screenshots at 2x.
import { expect, request as pwRequest, test } from '@playwright/test';
import { LAYOUT_DEFAULTS, layoutProblems } from './layout.mjs';
import { BASE, CSRF, P, proxy, signInAs, STAGING } from './helpers.mjs';

const RQ = 'https://staging-requests.overyondrdev.com';
const FB = 'https://staging-feedback.overyondrdev.com';
const AS = 'https://staging-assets.overyondrdev.com';
const RQ_KEY = process.env.STAGING_REQUESTS_KEY || '';
const FB_KEY = process.env.STAGING_FEEDBACK_KEY || '';
const SHOTS = process.env.E2E_SHOTS || '';
const ASSET = 'smpflyerdraft'; // the library twin's sample draft, open for feedback
const SAM = 'sam.requester@overyondr.com';
const MORGAN = 'morgan.manager@overyondr.com';
const DANA = 'dana.designer@overyondr.com';
const VAL = 'val.viewer@overyondr.com';
const BEA = 'bea.brand@overyondr.com';

test.skip(!STAGING || !RQ_KEY || !FB_KEY || process.env.E2E_DEMO !== '1', 'staging only, in the demo (E2E_DEMO=1), with the other twins\' CI keys (STAGING_REQUESTS_KEY, STAGING_FEEDBACK_KEY)');

/** A test session token from a twin (its /__staging/test-login with its CI key). */
async function tokenFrom(base, key, email) {
  const ctx = await pwRequest.newContext({ ...proxy });
  const res = await ctx.post(`${base}/__staging/test-login`, { headers: { 'x-staging-key': key }, data: { as: email } });
  expect(res.status(), `test sign-in at ${base} as ${email}`).toBe(200);
  const set = res.headers()['set-cookie'] || '';
  await ctx.dispose();
  const m = /yondr_test_session=([^;]+)/.exec(set);
  expect(m, 'a test session cookie').toBeTruthy();
  return m[1];
}
/** JSON calls to a site with a test session (and that site's CSRF headers on changes). */
function client(base, token, csrf) {
  const ctx = pwRequest.newContext({ ...proxy, extraHTTPHeaders: { cookie: `yondr_test_session=${token}` } });
  const call = async (method, path, data, raw) => {
    const c = await ctx;
    const headers = method === 'GET' ? {} : { ...csrf, ...(raw ? raw.headers : {}) };
    const res = await c.fetch(base + path, { method, headers, ...(raw ? { data: raw.body } : data !== undefined ? { data } : {}) });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status(), body };
  };
  return { get: (p) => call('GET', p), post: (p, d) => call('POST', p, d), patch: (p, d) => call('PATCH', p, d), put: (p, d, raw) => call('PUT', p, d, raw), dispose: async () => (await ctx).dispose() };
}
const ok = (r, what) => { expect(r.status, `${what}: ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(300); return r.body; };
const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}
async function cleanLayout(page, name) {
  const problems = await layoutProblems(page, { cards: LAYOUT_DEFAULTS.cards });
  expect(problems, `${name}: ${problems.join('; ')}`).toEqual([]);
}

test('request → project → progress; asset approved in the library → task Done', async ({ browser }) => {
  test.setTimeout(240_000);
  const rqTok = Object.fromEntries(await Promise.all([SAM, MORGAN, DANA].map(async (e) => [e, await tokenFrom(RQ, RQ_KEY, e)])));
  const fbTok = Object.fromEntries(await Promise.all([VAL, BEA].map(async (e) => [e, await tokenFrom(FB, FB_KEY, e)])));
  const rq = (email) => client(RQ, rqTok[email], { 'x-requested-with': 'mrp', origin: RQ });
  const tk = (token) => client(BASE, token, CSRF);

  // 1. An owner of Tasks chooses where approved requests land (Settings → Integrations).
  const owner = await browser.newContext({ baseURL: BASE, ...proxy, serviceWorkers: 'block' });
  await signInAs(owner, P.owner, { demo: true });
  const ownerApi = owner.request;
  const me = await (await ownerApi.get('/api/me')).json();
  const ws = me.workspaces[0].id;
  const set = await ownerApi.put('/api/integrations/settings', { headers: CSRF, data: { requests: { workspace_id: ws, templates: { '*': 'campaign' } } } });
  expect(set.status()).toBe(200);
  // Val (an Asset Library person) works in this workspace too.
  expect((await ownerApi.put(`/api/workspaces/${ws}/members`, { headers: CSRF, data: { email: VAL, role: 'member' } })).status()).toBe(200);

  // 2. Sam submits a presentation request with a reference file; Morgan approves it.
  const sam = rq(SAM);
  const created = ok(await sam.post('/api/requests', { type_id: 'presentation' }), 'new request');
  const ref = created.request.ref;
  ok(await sam.patch(`/api/requests/${ref}`, {
    title: 'E2E district deck', due_date: inDays(30), approver_email: MORGAN,
    brief: { objective: 'Help sales win districts.', audience: ['Schools (K-12)'], purpose: 'sales', starting_point: 'new', file_format: 'PowerPoint' },
  }), 'brief');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
  const up = await sam.put(`/api/requests/${ref}/files?kind=reference&name=district-map.png`, undefined, { headers: { 'content-type': 'image/png' }, body: png });
  expect(up.status, `upload: ${JSON.stringify(up.body).slice(0, 200)}`).toBeLessThan(300);
  ok(await sam.post(`/api/requests/${ref}/actions/submit`, {}), 'submit');
  const approved = ok(await rq(MORGAN).post(`/api/requests/${ref}/actions/approve`, {}), 'approve');
  expect(approved.request.status).toBe('approved');

  // 3. The project is in Tasks: the template, the brief, the file, the people.
  let panel;
  await expect.poll(async () => { panel = (await sam.get(`/api/requests/${ref}/tasks`)).body; return panel && panel.state; }, { timeout: 60_000 }).toBe('created');
  expect(panel.progress, 'Sam follows the project in Tasks, so he sees its progress').toBeTruthy();
  const pid = /\/p\/([\w-]+)$/.exec(panel.progress.url)[1];
  const pd = await (await ownerApi.get(`/api/projects/${pid}`)).json();
  expect(pd.project.source).toBe('requests');
  expect(pd.sections.map((s) => s.name)).toEqual(expect.arrayContaining(['Plan', 'Create', 'Review', 'Launch']));
  const deliver = pd.tasks.find((t) => t.title === 'Deliver: E2E district deck');
  expect(deliver.assignee).toBe(DANA);
  const br = await (await ownerApi.get(`/api/integrations/projects/${pid}/request`)).json();
  expect(br.request.ref).toBe(ref);
  expect(br.request.brief.some((l) => /Help sales win districts/.test(l.value))).toBe(true);
  expect(br.request.files.map((f) => f.name)).toContain('district-map.png');
  expect(panel.progress.done).toBe(0);

  // 4. Dana (the assignee) works in Tasks: the Deliver task and one more are done.
  const dana = tk(rqTok[DANA]);
  ok(await dana.post(`/api/tasks/${deliver.id}/complete`, { done: true }), 'Dana completes Deliver');
  const plan = pd.tasks.find((t) => t.title === 'Write the campaign brief');
  ok(await dana.post(`/api/tasks/${plan.id}/complete`, { done: true }), 'Dana completes a template task');
  panel = (await sam.get(`/api/requests/${ref}/tasks`)).body;
  expect(panel.progress.done).toBe(2);
  expect(panel.progress.percent).toBeGreaterThan(0);

  // 5. Val links the library's draft to a task she is working on.
  const val = tk(fbTok[VAL]);
  const design = pd.tasks.find((t) => t.title === 'Design the creative');
  ok(await val.patch(`/api/tasks/${design.id}`, { status: 'doing', assignee: VAL }), 'Val takes the design task');
  const linked = ok(await val.post(`/api/tasks/${design.id}/assets`, { asset: `${AS}/a/${ASSET}` }), 'link the asset');
  expect(linked.asset.id).toBe(ASSET);
  expect(linked.asset.thumb).toBe(`/api/integrations/assets/${ASSET}/thumb`);
  const version = linked.asset.version;
  expect(version.number).toBeGreaterThan(0);
  let view = ok(await val.get(`/api/tasks/${design.id}/assets`), 'assets on the task');
  expect(view.task.status).toBe('doing');

  // 6. Bea (Brand admin) approves this version in the library's review (the feedback tool's twin).
  const bea = client(FB, fbTok[BEA], { 'x-yondr-feedback': '1', origin: AS });
  ok(await bea.post('/api/reviews', { project: 'assets', asset: ASSET, state: 'approved', version: version.id, summary: 'E2E: approved' }), 'approve the review');

  // 7. Opening the task: Done, with the audit line; a second look changes nothing.
  view = ok(await val.get(`/api/tasks/${design.id}/assets`), 'assets after approval');
  expect(view.assets[0].review.state).toBe('approved');
  expect(view.task.status).toBe('done');
  const detail = ok(await val.get(`/api/tasks/${design.id}`), 'task');
  expect(detail.activity.filter((a) => a.action === 'review_result')).toHaveLength(1);
  view = ok(await val.get(`/api/tasks/${design.id}/assets`), 'again');
  expect(ok(await val.get(`/api/tasks/${design.id}`), 'task').activity.filter((a) => a.action === 'review_result')).toHaveLength(1);

  // Screenshots and layout (375 and 1280): the request page, the project's brief, the task's asset, Settings.
  for (const width of [1280, 375]) {
    const vp = { width, height: width === 375 ? 812 : 900 };
    const rp = await (await browser.newContext({ ...proxy, viewport: vp, deviceScaleFactor: 2 })).newPage();
    await rp.context().addCookies([{ name: 'yondr_test_session', value: rqTok[SAM], url: RQ }]);
    await rp.goto(`${RQ}/requests/${ref}`);
    await expect(rp.locator('.rq-tasks')).toBeVisible({ timeout: 20_000 });
    await rp.locator('.rq-tasks').scrollIntoViewIfNeeded();
    await shot(rp, `request-tasks-card-${width}`);
    await cleanLayout(rp, `request page at ${width}`);
    await rp.context().close();

    const op = await (await browser.newContext({ baseURL: BASE, ...proxy, viewport: vp, deviceScaleFactor: 2, serviceWorkers: 'block' })).newPage();
    await op.context().addInitScript((e) => { try { localStorage.setItem(`tour.done.${e}`, 'true'); } catch { /* */ } }, P.owner);
    await signInAs(op.context(), P.owner, { demo: true });
    await op.goto(`/p/${pid}/board`);
    await op.locator('.int-brief summary').click();
    await expect(op.locator('.int-brief .ib-dl')).toBeVisible();
    await shot(op, `project-brief-${width}`);
    await cleanLayout(op, `project at ${width}`);
    await op.goto('/settings');
    await expect(op.locator('#s-int')).toBeVisible();
    await op.locator('#s-int').scrollIntoViewIfNeeded();
    await shot(op, `settings-integrations-${width}`);
    await cleanLayout(op, `settings at ${width}`);
    await op.context().close();

    const vctx = await browser.newContext({ baseURL: BASE, ...proxy, viewport: vp, deviceScaleFactor: 2, serviceWorkers: 'block' });
    await vctx.addInitScript((e) => { try { localStorage.setItem(`tour.done.${e}`, 'true'); } catch { /* */ } }, VAL);
    await vctx.addCookies([{ name: 'yondr_test_session', value: fbTok[VAL], url: BASE }]);
    const vp2 = await vctx.newPage();
    await vp2.goto(`/p/${pid}/list?task=${design.id}`);
    await expect(vp2.locator('.ia-row')).toBeVisible({ timeout: 20_000 });
    await vp2.locator('.ia-row').scrollIntoViewIfNeeded();
    await expect.poll(() => vp2.locator('.ia-row .ia-thumb img').evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
    await shot(vp2, `task-asset-${width}`);
    await cleanLayout(vp2, `task panel at ${width}`);
    await vctx.close();
  }

  // Tidy: the shared sample draft goes back to In review on the feedback twin.
  await bea.post('/api/reviews', { project: 'assets', asset: ASSET, state: 'in_review', version: version.id, summary: '' });
  await Promise.all([sam.dispose(), dana.dispose(), val.dispose(), bea.dispose()]);
  await owner.close();
});
