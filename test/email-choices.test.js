// Each person's Email settings (handbook 06 "Email settings: each person chooses"; src/prefs.js, src/emailrule.js):
// asks right away or twice a day; mentions right away, as a roundup or off; everything else off or a roundup; earlier
// settings carry over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, OWNER, STAFF, call, makeEnv, task, world } from './helpers.js';
import { easternDate, inSlot, nextSlot, sendPendingEmails } from '../src/emailrule.js';
import { digests } from '../src/jobs.js';
import { DEFAULTS, cleanPrefs } from '../src/prefs.js';

async function mailEnv() {
  const env = await makeEnv({ EMAIL_ENABLED: 'on', RESEND_API_KEY: 're_test' }); // secret-scan: allow
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { for (const m of JSON.parse(init.body)) sent.push(m); return new Response('{}', { status: 200 }); };
  return { env, sent, restore: () => { globalThis.fetch = real; } };
}
const prefs = (env, as, body) => call(env, '/api/prefs', { method: 'PUT', as, body });
const comment = (env, as, taskId, who) => call(env, `/api/tasks/${taskId}/comments`, { method: 'POST', as, body: { body: `@{${who}} please look` } });
const toReview = (env, as, t, assignee) => call(env, `/api/tasks/${t.id}`, { method: 'PATCH', as, body: { status: 'review', assignee } });
const due = async (env, kind, to) => new Date((await env.DB.prepare('SELECT due_at FROM email_queue WHERE kind = ? AND recipient = ? AND sent_at IS NULL ORDER BY due_at').bind(kind, to).first()).due_at);

test('defaults and choices: asks right away (never off), mentions right away, everything else off', async () => {
  assert.equal(DEFAULTS.ask_mode, 'now');
  assert.equal(DEFAULTS.mention_mode, 'now');
  assert.equal(DEFAULTS.other_mode, 'off');
  assert.deepEqual([DEFAULTS.roundup_hour, DEFAULTS.roundup_day, DEFAULTS.roundup_workdays], [9, 1, true], 'Monday 9:00, working days');
  const env = await makeEnv();
  await world(env);
  for (const [k, v] of [['ask_mode', 'off'], ['mention_mode', 'sometimes'], ['other_mode', 'now'], ['roundup_day', 9]]) {
    assert.equal((await prefs(env, STAFF, { [k]: v })).status, 400, `${k}=${v} is refused`);
  }
  const r = await prefs(env, STAFF, { ask_mode: 'twice', mention_mode: 'weekly', other_mode: 'daily', roundup_hour: 11, roundup_day: 3, roundup_workdays: false });
  assert.deepEqual(r.data.prefs, { ...r.data.prefs, ask_mode: 'twice', mention_mode: 'weekly', other_mode: 'daily', roundup_hour: 11, roundup_day: 3, roundup_workdays: false });
});

test('earlier settings carry over without data loss', async () => {
  assert.equal(cleanPrefs({ email_action: false }).mention_mode, 'off', '"email me when something needs me" off → mentions off');
  assert.equal(cleanPrefs({ email_mentions: false }).mention_mode, 'off');
  assert.equal(cleanPrefs({ email_mentions: true }).mention_mode, 'now');
  assert.deepEqual([cleanPrefs({ digest: true, digest_hour: 15 }).other_mode, cleanPrefs({ digest: true, digest_hour: 15 }).roundup_hour], ['daily', 15], 'daily digest at H → everything else daily at H');
  assert.equal(cleanPrefs({ digest: true, digest_hour: 6 }).roundup_hour, 8, 'an early digest moves into working hours');
  assert.equal(cleanPrefs({ digest: false }).other_mode, 'off');
  assert.equal(cleanPrefs({ email_mentions: false, mention_mode: 'daily' }).mention_mode, 'daily', 'a new choice wins');
  // Stored as production has it today: read and saved through the API.
  const env = await makeEnv();
  await world(env);
  await env.DB.prepare("INSERT INTO prefs (email, data, updated_at) VALUES (?, ?, '2026-12-01T00:00:00Z')").bind(STAFF, JSON.stringify({ email_action: false, digest: true, digest_hour: 10, tz: 'UTC' })).run();
  const got = (await call(env, '/api/prefs', { as: STAFF })).data;
  assert.deepEqual([got.mention_mode, got.other_mode, got.roundup_hour, got.ask_mode, got.tz], ['off', 'daily', 10, 'now', 'UTC']);
  const saved = (await prefs(env, STAFF, { quiet: false })).data.prefs;
  assert.deepEqual([saved.mention_mode, saved.other_mode, saved.roundup_hour], ['off', 'daily', 10], 'saving something else keeps them');
  const row = JSON.parse((await env.DB.prepare('SELECT data FROM prefs WHERE email = ?').bind(STAFF).first()).data);
  assert.equal(row.other_mode, 'daily');
});

test('slots: twice a day, hourly, daily (working days or every day), weekly; Eastern time', () => {
  const p = { ...DEFAULTS, quiet: false };
  assert.equal(nextSlot(p, 'twice', new Date('2026-12-21T13:20:00Z')), '2026-12-21T14:00:00.000Z', 'Mon 8:20 → 9:00');
  assert.equal(nextSlot(p, 'twice', new Date('2026-12-21T15:00:00Z')), '2026-12-21T19:00:00.000Z', 'Mon 10:00 → 14:00');
  assert.equal(nextSlot(p, 'twice', new Date('2026-12-25T20:00:00Z')), '2026-12-28T14:00:00.000Z', 'Fri 15:00 → Mon 9:00');
  assert.equal(nextSlot(p, 'hourly', new Date('2026-12-21T15:20:00Z')), '2026-12-21T16:00:00.000Z');
  assert.equal(nextSlot({ ...p, quiet: true, quiet_start: 19, quiet_end: 8, tz: 'UTC' }, 'hourly', new Date('2026-12-21T20:10:00Z')), '2026-12-22T08:00:00.000Z', 'hourly waits for quiet hours');
  assert.equal(nextSlot(p, 'daily', new Date('2026-12-25T15:00:00Z')), '2026-12-28T14:00:00.000Z', 'Fri after 9 → Mon 9:00 (working days)');
  assert.equal(nextSlot({ ...p, roundup_workdays: false }, 'daily', new Date('2026-12-25T15:00:00Z')), '2026-12-26T14:00:00.000Z', 'every day → Sat');
  assert.equal(nextSlot({ ...p, roundup_day: 3, roundup_hour: 10 }, 'weekly', new Date('2026-12-21T15:00:00Z')), '2026-12-23T15:00:00.000Z', 'Wednesday 10:00');
  assert.equal(inSlot(p, 'twice', new Date('2026-12-26T14:05:00Z')), false, 'not on Saturday');
  assert.equal(inSlot(p, 'weekly', new Date('2026-12-21T14:30:00Z')), true, 'Monday 9:30');
});

test('asks twice a day: they wait for the slot and go together; still never off', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    await prefs(env, STAFF, { ask_mode: 'twice' });
    const a = await task(env, OWNER, { project_id: project, title: 'Deck' });
    const b = await task(env, OWNER, { project_id: project, title: 'Brief' });
    await toReview(env, OWNER, a, STAFF);
    await toReview(env, OWNER, b, STAFF);
    assert.equal(sent.length, 0, 'not right away');
    const slot = await due(env, 'ask', STAFF);
    assert.ok(inSlot({ ...DEFAULTS }, 'twice', slot), 'due at 9:00 or 14:00 Eastern on a working day');
    assert.equal(await sendPendingEmails(env, new Date(slot.getTime() - 60000)), 0);
    assert.equal(await sendPendingEmails(env, slot), 1, 'one email for both');
    assert.match(sent[0].subject, /^2 asks: Review: Deck, Review: Brief$/);
    assert.equal(sent[0].headers['List-Unsubscribe-Post'], undefined, 'asks can’t be turned off in one click');
    assert.equal(await sendPendingEmails(env, new Date(slot.getTime() + 86400000)), 0, 'never twice');
  } finally { restore(); }
});

test('mention roundups: no separate emails; one email at the roundup, even for one; no cap; off = Inbox only', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    await prefs(env, STAFF, { mention_mode: 'daily', roundup_hour: 10, tz: 'UTC', quiet: false });
    const t = await task(env, OWNER, { project_id: project, title: 'Hero' });
    await comment(env, ADMIN, t.id, STAFF);
    assert.equal(await sendPendingEmails(env, new Date(Date.now() + 11 * 60000)), 0, 'no right-away email');
    const slot = await due(env, 'mention', STAFF);
    assert.ok(inSlot({ ...DEFAULTS, roundup_hour: 10 }, 'daily', slot), 'at 10:00 Eastern on a working day');
    for (let i = 0; i < 10; i++) await env.DB.prepare("INSERT INTO email_sent (email_id, recipient, kind, task_id, at, day) VALUES (?, ?, 'mention', ?, ?, ?)").bind(`m${i}`, STAFF, `x${i}`, new Date(0).toISOString(), easternDate(slot)).run();
    assert.equal(await sendPendingEmails(env, slot), 1, 'a roundup is not capped');
    assert.match(sent[0].subject, /^Daily mentions: Hero$/);
    assert.equal(sent[0].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    // Hourly: at most one an hour.
    await prefs(env, ADMIN, { mention_mode: 'hourly', tz: 'UTC', quiet: false });
    const u = await task(env, OWNER, { project_id: project, title: 'One' });
    const v = await task(env, OWNER, { project_id: project, title: 'Two' });
    await comment(env, STAFF, u.id, ADMIN);
    await comment(env, OWNER, v.id, ADMIN);
    const hour = await due(env, 'mention', ADMIN);
    assert.equal(hour.getUTCMinutes(), 0, 'at the top of the hour');
    assert.equal(await sendPendingEmails(env, hour), 1);
    assert.match(sent[1].subject, /^Hourly mentions: One, Two$/);
    // Off: nothing queued.
    await prefs(env, OWNER, { mention_mode: 'off' });
    await comment(env, STAFF, u.id, OWNER);
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM email_queue WHERE recipient = ?').bind(OWNER).first()).n, 0);
  } finally { restore(); }
});

test('everything-else roundup weekly: on its day and hour only, lists the Inbox, never empty; a stored digest still runs', async () => {
  const { env, sent, restore } = await mailEnv();
  try {
    const { project } = await world(env);
    await task(env, OWNER, { project_id: project, title: 'Assigned thing', assignee: STAFF });
    await env.DB.prepare('UPDATE notifications SET updated_at = ?').bind('2026-12-20T12:00:00.000Z').run();
    await prefs(env, STAFF, { other_mode: 'weekly', roundup_day: 1, roundup_hour: 9 });
    assert.equal(await digests(env, new Date('2026-12-22T14:00:00Z')), 0, 'not on Tuesday');
    assert.equal(await digests(env, new Date('2026-12-21T15:00:00Z')), 0, 'not at 10:00');
    assert.equal(await digests(env, new Date('2026-12-21T14:00:00Z')), 1, 'Monday 9:00');
    assert.match(sent[0].subject, /^Your weekly roundup: 1 new in your Inbox/);
    assert.ok(sent[0].text.includes('Assigned thing'));
    assert.equal(await digests(env, new Date('2026-12-28T14:00:00Z')), 0, 'nothing new: no email');
    // A daily digest stored before the Email settings still goes, as a daily roundup at its hour.
    await env.DB.prepare("INSERT INTO prefs (email, data, updated_at) VALUES (?, ?, '2026-12-01T00:00:00Z')").bind(ADMIN, JSON.stringify({ digest: true, digest_hour: 11 })).run();
    await task(env, OWNER, { project_id: project, title: 'For Ben', assignee: ADMIN });
    await env.DB.prepare('UPDATE notifications SET updated_at = ? WHERE recipient = ?').bind('2026-12-22T12:00:00.000Z', ADMIN).run();
    assert.equal(await digests(env, new Date('2026-12-22T16:00:00Z')), 1, 'Tuesday 11:00 Eastern');
    assert.deepEqual(sent[1].to, [ADMIN]);
  } finally { restore(); }
});
