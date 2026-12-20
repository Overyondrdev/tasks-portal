// The platform's email rule (handbook 06 "Emails to people"; src/emailrule.js): asks right away and never switched
// off, mentions 10 minutes later (bundled, capped, can be switched off), everything else the Inbox and the optional
// daily summary; one email per task per person per hour; at most two reminders, working hours only; List-Unsubscribe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, OWNER, STAFF, call, makeEnv, task, world } from './helpers.js';
import { askReminders, easternDate, isWorkingTime, sendPendingEmails, unsubscribeToken, workingDaysSince } from '../src/emailrule.js';
import { digests } from '../src/jobs.js';
import { notifyTask } from '../src/inbox.js';
import { DEFAULTS, cleanPrefs } from '../src/prefs.js';

const MIN = 60000;
const later = (ms) => new Date(Date.now() + ms);

/** An env that "sends" through Resend, with every email it was handed. */
async function mailEnv(extra = {}) {
  const env = await makeEnv({ EMAIL_ENABLED: 'on', RESEND_API_KEY: 're_test', ...extra }); // secret-scan: allow
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { for (const m of JSON.parse(init.body)) sent.push(m); return new Response('{}', { status: 200 }); };
  return { env, sent, restore: () => { globalThis.fetch = real; } };
}
const comment = (env, as, taskId, who, text = 'please look') => call(env, `/api/tasks/${taskId}/comments`, { method: 'POST', as, body: { body: `@{${who}} ${text}` } });
const toReview = async (env, as, t, assignee) => call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as, body: { status: 'review', assignee } });

test('assignments are Inbox only; an ask (review) is emailed right away, even with mentions off, and says why', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { email_mentions: false, email_asks: false, tz: 'UTC', quiet: false } });
    const t = await task(env, OWNER, { project_id: project, title: 'Spring webinar brief', assignee: STAFF });
    assert.equal(sent.length, 0, 'an assignment that needs no reply is not emailed');
    assert.equal(await sendPendingEmails(env, later(30 * MIN)), 0);
    await call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as: OWNER, body: { assignee: ADMIN } });
    await toReview(env, OWNER, t, STAFF);
    assert.equal(sent.length, 1, 'the ask went out during the request');
    const m = sent[0];
    assert.equal(m.subject, 'Review: Spring webinar brief');
    assert.deepEqual(m.to, [STAFF]);
    assert.deepEqual(m.reply_to, [OWNER], 'Reply-To the person who asked');
    assert.match(m.from, /tasks@overyondrdev\.com/);
    assert.match(m.text, /You’re getting this because/);
    assert.match(m.text, /\/t\//);
    assert.match(m.text, /Email settings: https:\/\/tasks\.overyondrdev\.com\/settings#email/);
    assert.equal(m.headers['List-Unsubscribe'], '<https://tasks.overyondrdev.com/settings#email>', 'asks: the link opens settings');
    assert.equal(m.headers['List-Unsubscribe-Post'], undefined, 'asks can’t be turned off in one click');
    assert.equal((await call(env, '/api/prefs', { as: STAFF })).data.email_asks, true, 'asks stay on');
    assert.equal(await sendPendingEmails(env, later(2 * 3600000)), 0, 'never twice');
  } finally { restore(); }
});

test('never about your own action; the same open ask is never sent twice', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    const t = await task(env, OWNER, { project_id: project, title: 'Own', assignee: STAFF });
    await comment(env, STAFF, t.id, STAFF, 'note to self');
    await toReview(env, STAFF, t, STAFF);
    assert.equal(await sendPendingEmails(env, later(20 * MIN)), 0);
    assert.equal(sent.length, 0);
    const row = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(t.id).first();
    await env.DB.prepare('UPDATE tasks SET status = ?, assignee_email = ? WHERE id = ?').bind('doing', STAFF, t.id).run();
    await notifyTask(env, {}, { task: row, kind: 'changes_requested', actor: 'asset-library', recipients: [STAFF], snippet: 'Changes requested on Hero' });
    await notifyTask(env, {}, { task: row, kind: 'changes_requested', actor: 'asset-library', recipients: [STAFF], snippet: 'Changes requested on Hero' });
    assert.equal(sent.length, 1, 'one email for the open ask');
    assert.equal(sent[0].subject, 'Changes requested: Own');
    assert.equal(sent[0].reply_to, undefined, 'no person to reply to');
  } finally { restore(); }
});

test('mentions: 10 minutes later if unread; read = no email; 3 or more = one email; switchable; one-click headers', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { tz: 'UTC', quiet: false } });
    const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((x) => task(env, OWNER, { project_id: project, title: `Task ${x}` })));
    await comment(env, ADMIN, a.id, STAFF);
    await comment(env, ADMIN, b.id, STAFF);
    assert.equal(await sendPendingEmails(env, new Date()), 0, 'not before 10 minutes');
    await call(env, `/api/tasks/${b.id}`, { as: STAFF }); // seen in the app
    assert.equal(await sendPendingEmails(env, later(11 * MIN)), 1);
    assert.equal(sent[0].subject, `${sent[0].subject.split(' mentioned')[0]} mentioned you: Task A`);
    assert.deepEqual(sent[0].reply_to, [ADMIN]);
    assert.match(sent[0].headers['List-Unsubscribe'], /^<https:\/\/tasks\.overyondrdev\.com\/email\/unsubscribe\?t=[\w-]+\.[\w-]+>$/);
    assert.equal(sent[0].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    // Three tasks waiting → one email listing them.
    for (const t of [b, c, d]) await comment(env, OWNER, t.id, STAFF, 'again');
    assert.equal(await sendPendingEmails(env, later(12 * MIN)), 1);
    assert.equal(sent.length, 2);
    assert.match(sent[1].subject, /^3 mentions: Task B, Task C and 1 more$/);
    for (const x of ['Task B', 'Task C', 'Task D']) assert.ok(sent[1].text.includes(x));
    // Switched off: nothing.
    await call(env, '/api/prefs', { method: 'PUT', as: ADMIN, body: { email_mentions: false } });
    await comment(env, OWNER, a.id, ADMIN);
    assert.equal(await sendPendingEmails(env, later(2 * 3600000)), 0);
  } finally { restore(); }
});

test('one email per task per person per hour for mentions; asks never held back; at most 10 mention emails a day', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { tz: 'UTC', quiet: false } });
    const t = await task(env, OWNER, { project_id: project, title: 'Hourly' });
    await comment(env, ADMIN, t.id, STAFF);
    assert.equal(await sendPendingEmails(env, later(11 * MIN)), 1);
    // Another mention on the same task 20 minutes later waits for the hour.
    await env.DB.prepare('UPDATE email_sent SET at = ?').bind(new Date(Date.now() - 20 * MIN).toISOString()).run();
    await call(env, `/api/inbox/read`, { method: 'POST', as: STAFF, body: { all: true } });
    await comment(env, OWNER, t.id, STAFF, 'one more thing');
    assert.equal(await sendPendingEmails(env, later(11 * MIN)), 0, 'the mention is held back');
    const m = await env.DB.prepare("SELECT due_at FROM email_queue WHERE kind = 'mention' AND sent_at IS NULL").first();
    assert.ok(Date.parse(m.due_at) >= Date.now() + 39 * MIN, 'due when the hour is up');
    // An ask on the same task inside that hour is NOT held back (handbook PR #148): it goes right away.
    await toReview(env, OWNER, t, STAFF);
    assert.equal(sent.length, 2, 'the ask went out at once');
    assert.equal(sent[1].subject, 'Review: Hourly');
    assert.match(sent[1].text, /also mentioned you on it/, 'the held mention rides along with the ask');
    assert.equal(await sendPendingEmails(env, later(2 * 3600000)), 0, 'and is not sent again');
    assert.equal(sent.length, 2);
    await call(env, '/api/prefs', { method: 'PUT', as: ADMIN, body: { tz: 'UTC', quiet: false } });
    // Daily cap: 10 mention emails already today → the 11th stays in the bell (and the summary).
    const now = later(11 * MIN);
    for (let i = 0; i < 10; i++) await env.DB.prepare("INSERT INTO email_sent (email_id, recipient, kind, task_id, at, day) VALUES (?, ?, 'mention', ?, ?, ?)").bind(`m${i}`, ADMIN, `x${i}`, new Date(0).toISOString(), easternDate(now)).run();
    const u = await task(env, OWNER, { project_id: project, title: 'Capped' });
    await comment(env, STAFF, u.id, ADMIN);
    assert.equal(await sendPendingEmails(env, now), 0);
    assert.equal((await env.DB.prepare('SELECT skipped FROM email_queue WHERE recipient = ?').bind(ADMIN).first()).skipped, 'capped');
    assert.ok((await call(env, '/api/inbox', { as: ADMIN })).data.items.some((i) => i.task_id === u.id), 'still in the bell');
  } finally { restore(); }
});

test('reminders: only for open asks, after 2 and 5 working days, working hours only, then overdue + one note to the asker', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    const t = await task(env, OWNER, { project_id: project, title: 'Approve the deck' });
    await toReview(env, OWNER, t, STAFF);
    assert.equal(sent.length, 1);
    const mon = '2026-12-14T15:00:00.000Z'; // Monday 10:00 Eastern
    await env.DB.prepare('UPDATE email_queue SET sent_at = ?').bind(mon).run();
    await env.DB.prepare('UPDATE email_sent SET at = ?').bind(mon).run();
    const run = (iso) => askReminders(env, {}, new Date(iso));
    assert.equal(await run('2026-12-15T15:00:00Z'), 0, '1 working day: not yet');
    assert.equal(await run('2026-12-16T03:30:00Z'), 0, 'Tuesday 22:30 Eastern: outside working hours');
    assert.equal(await run('2026-12-16T15:00:00Z'), 1, '2 working days: first reminder');
    assert.equal(sent[1].subject, 'Reminder: Review: Approve the deck');
    assert.equal(await run('2026-12-17T15:00:00Z'), 0);
    assert.equal(await run('2026-12-19T15:00:00Z'), 0, 'Saturday');
    assert.equal(await run('2026-12-21T15:00:00Z'), 1, '5 working days: second and last');
    assert.match(sent[2].text, /last reminder/);
    assert.equal(await run('2026-12-28T15:00:00Z'), 0, 'never a third');
    const s = (await call(env, '/api/inbox', { as: STAFF })).data.items;
    assert.ok(s.some((i) => i.kinds.includes('ask_overdue')), 'overdue in the app');
    const o = (await call(env, '/api/inbox', { as: OWNER })).data.items.filter((i) => i.kinds.includes('ask_unanswered'));
    assert.equal(o.length, 1, 'one note to the person who asked');
    // An answered ask gets no reminder.
    const u = await task(env, OWNER, { project_id: project, title: 'Answered' });
    await toReview(env, OWNER, u, ADMIN);
    await env.DB.prepare('UPDATE email_queue SET sent_at = ? WHERE task_id = ?').bind(mon, u.id).run();
    await env.DB.prepare('UPDATE email_sent SET at = ? WHERE task_id = ?').bind(mon, u.id).run();
    await call(env, `/api/tasks/${u.id}`, { method: 'PATCH', as: ADMIN, body: { status: 'done' } });
    const before = sent.length;
    assert.equal(await run('2026-12-16T16:00:00Z'), 0);
    assert.equal(sent.length, before);
  } finally { restore(); }
});

test('working time and working days (Eastern)', () => {
  assert.equal(isWorkingTime(new Date('2026-12-21T13:00:00Z')), true, 'Mon 8:00');
  assert.equal(isWorkingTime(new Date('2026-12-21T12:59:00Z')), false, 'Mon 7:59');
  assert.equal(isWorkingTime(new Date('2026-12-21T23:00:00Z')), false, 'Mon 18:00');
  assert.equal(isWorkingTime(new Date('2026-12-19T15:00:00Z')), false, 'Saturday');
  assert.equal(workingDaysSince('2026-12-18T15:00:00Z', new Date('2026-12-21T15:00:00Z')), 1, 'Fri → Mon');
  assert.equal(workingDaysSince('2026-12-14T15:00:00Z', new Date('2026-12-21T15:00:00Z')), 5);
});

test('daily summary: off by default, at the person’s hour on working days, never empty, one-click off', async () => {
  assert.equal(DEFAULTS.digest, false);
  assert.equal(cleanPrefs({ digest_hour: 3 }).digest_hour, 8, 'working hours only');
  assert.equal(cleanPrefs({ email_action: false }).email_mentions, false, 'the old switch carries over');
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    const monday9 = new Date('2026-12-21T14:00:00Z');
    await task(env, OWNER, { project_id: project, title: 'Brief', assignee: STAFF });
    await env.DB.prepare('UPDATE notifications SET created_at = ?, updated_at = ?').bind('2026-12-21T12:00:00.000Z', '2026-12-21T12:00:00.000Z').run();
    assert.equal(await digests(env, monday9), 0, 'off by default');
    await call(env, '/api/prefs', { method: 'PUT', as: STAFF, body: { digest: true, digest_hour: 9 } });
    await call(env, '/api/prefs', { method: 'PUT', as: ADMIN, body: { digest: true, digest_hour: 9 } });
    assert.equal(await digests(env, new Date('2026-12-19T14:00:00Z')), 0, 'not on Saturday');
    assert.equal(await digests(env, new Date('2026-12-21T15:00:00Z')), 0, 'not at another hour');
    assert.equal(await digests(env, monday9), 1, 'STAFF has news; ADMIN has none: no empty summary');
    assert.equal(sent[0].to[0], STAFF);
    assert.match(sent[0].subject, /^Your daily summary: 1 new in your Inbox/);
    assert.ok(sent[0].text.includes('Brief'));
    assert.equal(sent[0].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.equal(await digests(env, new Date('2026-12-21T14:30:00Z')), 0, 'once a day');
    // One click (no session): the summary goes off for that person only.
    const link = sent[0].headers['List-Unsubscribe'].slice(1, -1).replace('https://tasks.overyondrdev.com', '');
    const r = await call(env, link, { method: 'POST', as: null, csrf: false, raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 200);
    assert.equal((await call(env, '/api/prefs', { as: STAFF })).data.digest, false);
    assert.equal((await call(env, '/api/prefs', { as: ADMIN })).data.digest, true);
  } finally { restore(); }
});

test('one-click unsubscribe: signed, optional kinds only; GET opens settings', async () => {
  const env = await makeEnv();
  await world(env);
  const good = await unsubscribeToken(env, STAFF, 'mentions');
  const post = (t) => call(env, `/email/unsubscribe?t=${encodeURIComponent(t)}`, { method: 'POST', as: null, csrf: false });
  const [p, s] = good.split('.');
  const forged = `${Buffer.from(JSON.stringify({ e: ADMIN, k: 'mentions' })).toString('base64url')}.${s}`;
  assert.equal((await post(forged)).status, 400, 'a changed payload fails the signature');
  assert.equal((await post(`${p}.${s.slice(0, -2)}AA`)).status, 400);
  assert.equal((await post('nonsense')).status, 400);
  const asks = await unsubscribeToken(env, STAFF, 'asks');
  assert.equal((await post(asks)).status, 400, 'asks can’t be turned off');
  assert.equal((await call(env, '/api/prefs', { as: ADMIN })).data.email_mentions, true);
  assert.equal((await post(good)).status, 200);
  assert.equal((await call(env, '/api/prefs', { as: STAFF })).data.email_mentions, false);
  const g = await call(env, `/email/unsubscribe?t=${good}`, { as: null });
  assert.equal(g.status, 302);
  assert.equal(g.res.headers.get('location'), '/settings#email');
});

test('staging: never sent, kept in the Outbox', async () => {
  const st = await makeEnv({ STAGING: '1', EMAIL_ENABLED: 'off' });
  const { project } = await world(st);
  const t = await task(st, OWNER, { project_id: project, title: 'Staging ask' });
  await toReview(st, OWNER, t, STAFF);
  const box = await st.DB.prepare('SELECT * FROM staging_outbox').all();
  assert.equal(box.results.length, 1);
  assert.equal(box.results[0].subject, 'Review: Staging ask');
});
