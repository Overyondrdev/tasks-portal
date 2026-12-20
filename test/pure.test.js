// Pure rules: fractional ranks, natural dates, recurrence, rich text, roles, quiet hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGITS, isRank, rankAfter, rankAt, rankBefore, rankBetween, spreadRanks, byRank } from '../public/js/rank.js';
import { addMonths, dueGroup, parseDue, parseQuickAdd } from '../public/js/dates.js';
import { cleanRule, describeRule, nextDue } from '../public/js/recur.js';
import { mentionsIn, renderRich } from '../public/js/text.js';
import { projectLevel } from '../src/access.js';
import { emailDueAt, inQuietHours, cleanPrefs, DEFAULTS } from '../src/prefs.js';
import { opsRoleProblem } from '../src/ops.js';

test('ranks: always strictly between, never ending in 0', () => {
  assert.equal(DIGITS, [...DIGITS].sort().join(''), 'digits sort like strings');
  const cases = [[null, null], [null, '1'], ['1', null], ['1', '2'], ['V', 'W'], ['0V', '1'], ['z', null], ['zz', null], [null, '01'], ['a', 'a1']];
  for (const [a, b] of cases) {
    const r = rankBetween(a, b);
    assert.ok(isRank(r), `${r} is a rank`);
    if (a != null) assert.ok(r > a, `${r} > ${a}`);
    if (b != null) assert.ok(r < b, `${r} < ${b}`);
  }
  assert.throws(() => rankBetween('b', 'a'));
});

test('ranks: 2,000 random inserts keep a consistent order and short keys', () => {
  let list = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 2000; i++) {
    const at = Math.floor(rnd() * (list.length + 1));
    const r = rankAt(list, at);
    list.splice(at, 0, { id: `t${i}`, rank: r });
    if (i % 250 === 0) for (let k = 1; k < list.length; k++) assert.ok(list[k - 1].rank < list[k].rank, 'sorted');
  }
  assert.ok(Math.max(...list.map((x) => x.rank.length)) < 40, 'keys stay short');
  const sorted = [...list].sort(byRank).map((x) => x.id);
  assert.deepEqual(sorted, list.map((x) => x.id));
});

test('ranks: appending and prepending repeatedly; spread', () => {
  let last = null; let first = null;
  for (let i = 0; i < 500; i++) { const r = rankAfter(last); assert.ok(last == null || r > last); last = r; }
  for (let i = 0; i < 500; i++) { const r = rankBefore(first); assert.ok(first == null || r < first); first = r; }
  const s = spreadRanks(10);
  assert.deepEqual([...s].sort(), s);
  // Equal ranks (two people dropped into the same gap): the next drop still lands somewhere valid.
  assert.ok(isRank(rankAt([{ rank: 'V' }, { rank: 'V' }], 1)));
});

test('natural due dates', () => {
  const T = '2026-12-10'; // a Thursday
  const cases = { today: T, tod: T, tomorrow: '2026-12-11', tmr: '2026-12-11', fri: '2026-12-11', friday: '2026-12-11', thu: '2026-12-17', mon: '2026-12-14',
    'next week': '2026-12-14', 'next fri': '2026-12-18', 'next month': '2027-01-01', eow: '2026-12-11', eom: '2026-12-31', 'in 3 days': '2026-12-13', '2w': '2026-12-24',
    'dec 12': '2026-12-12', '12 dec': '2026-12-12', 'jan 5': '2027-01-05', 'december 31st': '2026-12-31', '12/31': '2026-12-31', '1/2': '2027-01-02', '2027-02-03': '2027-02-03' };
  for (const [s, want] of Object.entries(cases)) assert.equal(parseDue(s, T), want, s);
  for (const s of ['banana', 'feb 30', '13/40', '', 'the']) assert.equal(parseDue(s, T), null, s);
});

test('quick add pulls the date, priority and tags off the title', () => {
  const T = '2026-12-10';
  assert.deepEqual(parseQuickAdd('Send the deck fri #sales !high', T), { title: 'Send the deck', due: '2026-12-11', priority: 'high', tags: ['sales'] });
  assert.deepEqual(parseQuickAdd('Book venue next week', T), { title: 'Book venue', due: '2026-12-14', priority: null, tags: [] });
  assert.equal(parseQuickAdd('Report due in 3 days', T).title, 'Report');
  // Words that are usually part of a title stay in it.
  assert.deepEqual(parseQuickAdd('Call Tom', T), { title: 'Call Tom', due: null, priority: null, tags: [] });
  assert.equal(parseQuickAdd('Sun cream shoot', T).due, null);
  assert.equal(parseQuickAdd('Plan Friday event', T).title, 'Plan Friday event');
  assert.equal(parseQuickAdd('tomorrow', T).title, 'tomorrow', 'a lone date word stays the title');
});

test('My Tasks groups', () => {
  const T = '2026-12-10';
  assert.equal(dueGroup('2026-12-09', T), 'overdue');
  assert.equal(dueGroup(T, T), 'today');
  assert.equal(dueGroup('2026-12-17', T), 'upcoming');
  assert.equal(dueGroup('2026-12-18', T), 'later');
  assert.equal(dueGroup(null, T), 'later');
});

test('recurrence', () => {
  assert.equal(nextDue({ freq: 'daily', interval: 1 }, '2026-12-10'), '2026-12-11');
  assert.equal(nextDue({ freq: 'daily', interval: 3 }, '2026-12-30'), '2027-01-02');
  assert.equal(nextDue({ freq: 'weekdays' }, '2026-12-11'), '2026-12-14', 'Friday → Monday');
  assert.equal(nextDue({ freq: 'weekly', interval: 1 }, '2026-12-10'), '2026-12-17');
  assert.equal(nextDue({ freq: 'weekly', interval: 1, days: [1, 4] }, '2026-12-10'), '2026-12-14', 'Thu → next Mon');
  assert.equal(nextDue({ freq: 'weekly', interval: 2, days: [1, 4] }, '2026-12-14'), '2026-12-17', 'Mon → Thu same week');
  assert.equal(nextDue({ freq: 'weekly', interval: 2, days: [1, 4] }, '2026-12-17'), '2026-12-28', 'Thu → Mon two weeks on');
  assert.equal(nextDue({ freq: 'monthly', interval: 1 }, '2026-01-31'), '2026-02-28');
  assert.equal(nextDue({ freq: 'monthly', interval: 1, anchor: 31 }, '2026-02-28'), '2026-03-31', 'back to the 31st');
  assert.equal(nextDue({ freq: 'yearly', interval: 1, anchor: 29 }, '2028-02-29'), '2029-02-28');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(cleanRule({ freq: 'hourly' }), null);
  assert.deepEqual(cleanRule({ freq: 'weekly', interval: 500, days: [9, 1, 1] }), { freq: 'weekly', interval: 99, days: [1] });
  assert.equal(describeRule({ freq: 'weekly', interval: 2, days: [1, 4] }), 'Every 2 weeks on Mon, Thu');
});

test('rich text escapes everything and keeps only safe marks', () => {
  const out = renderRich('**Hi** <script>alert(1)</script> [x](javascript:alert(1)) https://ex.overyondrdev.com/a?b=1&c=2\n- one\n- two @{cy.staff@overyondr.com}', () => 'Cy');
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(!/href="javascript/.test(out));
  assert.ok(out.includes('<strong>Hi</strong>'));
  assert.ok(out.includes('<ul><li>one</li>'));
  assert.ok(out.includes('href="https://ex.overyondrdev.com/a?b=1&amp;c=2"'));
  assert.ok(out.includes('@Cy</span>'));
  assert.ok(!renderRich('"><img src=x onerror=alert(1)>').includes('<img'));
  assert.deepEqual(mentionsIn('hi @{Cy.Staff@overyondr.com} and @{cy.staff@overyondr.com} @bob'), ['cy.staff@overyondr.com']);
});

test('project levels (roles enforced in the Worker)', () => {
  const L = (o) => projectLevel(o);
  assert.equal(L({ ws: 'member', privacy: 'workspace' }), 'edit');
  assert.equal(L({ ws: 'member', privacy: 'private' }), 'none', 'private: members only');
  assert.equal(L({ ws: 'member', privacy: 'private', pm: 'viewer' }), 'view');
  assert.equal(L({ ws: 'guest', privacy: 'workspace' }), 'none', 'guests see only what they are added to');
  assert.equal(L({ ws: 'guest', pm: 'viewer' }), 'view');
  assert.equal(L({ ws: 'guest', pm: 'member' }), 'edit');
  assert.equal(L({ ws: 'admin', privacy: 'private' }), 'manage');
  assert.equal(L({ app: 'owner' }), 'manage');
  assert.equal(L({ app: 'admin' }), 'none', 'app admins manage members, not every project');
  assert.equal(L({ app: 'owner', personal: true, pm: null }), 'none', 'a personal list is its owner’s alone');
  assert.equal(L({ personal: true, pm: 'admin' }), 'manage');
  assert.equal(L({ ws: 'member', pm: 'admin' }), 'manage');
});

test('quiet hours and the email delay', () => {
  const p = cleanPrefs({ tz: 'UTC', quiet: true, quiet_start: 19, quiet_end: 8 });
  assert.equal(inQuietHours(p, new Date('2026-12-10T20:00:00Z')), true);
  assert.equal(inQuietHours(p, new Date('2026-12-10T07:59:00Z')), true);
  assert.equal(inQuietHours(p, new Date('2026-12-10T12:00:00Z')), false);
  assert.equal(emailDueAt(p, new Date('2026-12-10T12:00:00Z')), '2026-12-10T12:10:00.000Z', '10 minutes later');
  assert.equal(emailDueAt(p, new Date('2026-12-10T21:00:00Z')), '2026-12-11T08:00:00.000Z', 'after quiet hours');
  assert.equal(inQuietHours({ ...p, quiet: false }, new Date('2026-12-10T21:00:00Z')), false);
  assert.throws(() => cleanPrefs({ tz: 'Mars/Base' }));
  assert.deepEqual(cleanPrefs({ off: ['assigned', 'comment', 'nope'] }).off, ['comment'], 'assigned and mentions can’t be turned off');
  assert.equal(DEFAULTS.other_mode, 'off', 'roundups are opt-in');
});

test('Ops role rules never lock anyone out', () => {
  assert.equal(opsRoleProblem({ actorEmail: 'a', targetEmail: 'a', current: null, next: 'admin', owners: 2 })[0], 403);
  assert.equal(opsRoleProblem({ actorEmail: 'a', targetEmail: 'b', secretOwner: true, current: 'owner', next: null, owners: 2 })[0], 409);
  assert.equal(opsRoleProblem({ actorEmail: 'a', targetEmail: 'b', current: 'owner', next: null, owners: 1 })[0], 409);
  assert.equal(opsRoleProblem({ actorEmail: 'a', targetEmail: 'b', current: null, next: 'king', owners: 2 })[0], 400);
  assert.equal(opsRoleProblem({ actorEmail: 'a', targetEmail: 'b', current: null, next: 'admin', owners: 2 }), null);
});
