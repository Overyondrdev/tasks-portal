// Dates without times: tasks are due on a DAY ("YYYY-MM-DD"), never at an instant, so a due date means the same day
// for everyone. Shared by the Worker (quick add, recurrence, due-soon alerts) and the browser.
//
// parseDue('tomorrow', today) understands the short phrases people type in quick add:
//   today · tod · tonight · tomorrow · tmr · tom · yesterday
//   mon … sun, monday … sunday (the next one; "next fri" = the one after this week's)
//   next week (next Monday) · next month (the 1st) · this week / end of week / eow (Friday) · end of month / eom
//   in 3 days · in 2 weeks · in 1 month · 3d · 2w · 1m
//   dec 12 · 12 dec · december 12th · 12/31 (month/day, Yondr is US-based) · 2026-12-31
// It returns null when the text is not a date, so the caller can keep it as part of the title.

const DAY = 86400000;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoDate = (s) => typeof s === 'string' && ISO_RE.test(s) && toIso(fromIso(s)) === s;

/** "YYYY-MM-DD" → a Date at 00:00 UTC (dates are calendar days; UTC keeps the arithmetic exact). */
export function fromIso(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export const toIso = (d) => d.toISOString().slice(0, 10);
export const addDays = (iso, n) => toIso(new Date(fromIso(iso).getTime() + n * DAY));
export const weekday = (iso) => fromIso(iso).getUTCDay(); // 0 = Sunday
export const daysBetween = (a, b) => Math.round((fromIso(b) - fromIso(a)) / DAY);

/** Today as "YYYY-MM-DD" in a time zone (IANA name), e.g. the person's own. */
export function todayIn(timeZone, now = new Date()) {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    if (ISO_RE.test(p)) return p;
  } catch { /* unknown zone */ }
  return toIso(now);
}
/** The hour (0–23) in a time zone. */
export function hourIn(timeZone, now = new Date()) {
  try {
    const h = new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || 'UTC', hour: '2-digit', hour12: false }).format(now);
    return Number(h) % 24;
  } catch { return now.getUTCHours(); }
}

/** Last day of the month of `iso`. */
export function endOfMonth(iso) {
  const d = fromIso(iso);
  return toIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}
/** Same day `n` months later, clamped to the month's last day (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(iso, n, dayOfMonth = null) {
  const d = fromIso(iso);
  const want = dayOfMonth || d.getUTCDate();
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return toIso(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(want, last))));
}
/** Monday of the week containing `iso`. */
export function startOfWeek(iso) {
  const wd = weekday(iso);
  return addDays(iso, wd === 0 ? -6 : 1 - wd);
}

function monthIndex(word) {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w.length < 3) return -1;
  return MONTHS.findIndex((m) => m.startsWith(w));
}
function weekdayIndex(word) {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w.length < 2) return -1;
  const aliases = { tues: 2, tue: 2, wed: 3, weds: 3, thu: 4, thur: 4, thurs: 4 };
  if (w in aliases) return aliases[w];
  if (w.length < 3) return -1;
  return WEEKDAYS.findIndex((d) => d.startsWith(w));
}
/** The next date (after today, or today when `includeToday`) on day `m`/`d`. */
function nextMonthDay(today, m, d) {
  const t = fromIso(today);
  for (let y = t.getUTCFullYear(); y <= t.getUTCFullYear() + 1; y++) {
    const c = new Date(Date.UTC(y, m, d));
    if (c.getUTCMonth() !== m) return null; // Feb 30
    if (toIso(c) >= today) return toIso(c);
  }
  return null;
}

/** Parse a due-date phrase. `today` = "YYYY-MM-DD". Returns "YYYY-MM-DD" or null. */
export function parseDue(text, today) {
  const s = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/^(due|by|on) /, '');
  if (!s) return null;
  if (isIsoDate(s)) return s;
  if (['today', 'tod', 'tonight', 'now'].includes(s)) return today;
  if (['tomorrow', 'tmr', 'tom', 'tmrw', 'tomorow'].includes(s)) return addDays(today, 1);
  if (s === 'yesterday') return addDays(today, -1);
  if (['next week', 'nw'].includes(s)) return addDays(startOfWeek(today), 7);
  if (s === 'next month') { const d = fromIso(today); return toIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))); }
  if (['this week', 'end of week', 'eow', 'end of the week'].includes(s)) {
    const fri = addDays(startOfWeek(today), 4);
    return fri >= today ? fri : addDays(fri, 7);
  }
  if (['end of month', 'eom', 'end of the month'].includes(s)) return endOfMonth(today);
  let m = s.match(/^(?:in )?(\d{1,3}) ?(d|day|days|w|wk|wks|week|weeks|m|mo|month|months)$/);
  if (m && (s.startsWith('in ') || /^\d{1,3}[dwm]$/.test(s))) {
    const n = Number(m[1]);
    const u = m[2][0];
    if (u === 'd') return addDays(today, n);
    if (u === 'w') return addDays(today, 7 * n);
    return addMonths(today, n);
  }
  m = s.match(/^(next |this )?([a-z.]+)$/);
  if (m) {
    const wd = weekdayIndex(m[2]);
    if (wd >= 0) {
      let diff = (wd - weekday(today) + 7) % 7;
      if (diff === 0) diff = m[1] === 'this ' ? 0 : 7;
      if (m[1] === 'next ') {
        // "next fri": Friday of next week.
        return addDays(addDays(startOfWeek(today), 7), (wd + 6) % 7);
      }
      return addDays(today, diff);
    }
  }
  m = s.match(/^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/) || null;
  if (m && monthIndex(m[1]) >= 0) return withYear(today, monthIndex(m[1]), Number(m[2]), m[3]);
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?:,? (\d{4}))?$/);
  if (m && monthIndex(m[2]) >= 0) return withYear(today, monthIndex(m[2]), Number(m[1]), m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : null;
    return withYear(today, Number(m[1]) - 1, Number(m[2]), y);
  }
  return null;
}
function withYear(today, month, day, year) {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  if (year) {
    const c = new Date(Date.UTC(Number(year), month, day));
    return c.getUTCMonth() === month ? toIso(c) : null;
  }
  return nextMonthDay(today, month, day);
}

const QUICK_ADD_AMBIGUOUS = new Set(['tom', 'sun', 'sat', 'wed', 'now', 'tonight', 'nw', 'mar', 'may']);

/**
 * Quick add: pull a due date, a priority (!high, !1…!4) and #tags off a task title.
 * "Draft the brief tomorrow #social !high" → { title: 'Draft the brief', due: <tomorrow>, priority: 'high', tags: ['social'] }.
 * The date is looked for at the END of the title (up to four words), so "Plan Friday's event" stays a title.
 */
export function parseQuickAdd(text, today) {
  let words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const tags = [];
  let priority = null;
  const PRI = { '!urgent': 'urgent', '!1': 'urgent', '!high': 'high', '!2': 'high', '!medium': 'medium', '!med': 'medium', '!3': 'medium', '!low': 'low', '!4': 'low' };
  words = words.filter((w) => {
    const lw = w.toLowerCase();
    if (PRI[lw]) { priority = PRI[lw]; return false; }
    const t = w.match(/^#([\p{L}\p{N}_-]{1,40})$/u);
    if (t) { if (!tags.includes(t[1].toLowerCase())) tags.push(t[1].toLowerCase()); return false; }
    return true;
  });
  let due = null;
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    const tail = words.slice(-n).join(' ');
    // Single words that are more often part of a title ("Call Tom", "Sun cream shoot") don't count as dates here.
    if (n === 1 && QUICK_ADD_AMBIGUOUS.has(tail.toLowerCase())) continue;
    const d = parseDue(tail, today);
    if (d) { due = d; words = words.slice(0, -n); break; }
  }
  if (words.length && /^(due|by|on)$/i.test(words[words.length - 1]) && due) words = words.slice(0, -1);
  return { title: words.join(' '), due, priority, tags };
}

/** "Today", "Tomorrow", "Fri", "12 Dec", "12 Dec 2027": short and plain. */
export function dueLabel(iso, today) {
  if (!iso) return '';
  const diff = daysBetween(today, iso);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const d = fromIso(iso);
  if (diff > 1 && diff < 7) return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const sameYear = d.getUTCFullYear() === fromIso(today).getUTCFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

/** My Tasks groups: overdue · today · upcoming (next 7 days) · later (later, or no date). */
export function dueGroup(iso, today) {
  if (!iso) return 'later';
  const diff = daysBetween(today, iso);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff <= 7) return 'upcoming';
  return 'later';
}
