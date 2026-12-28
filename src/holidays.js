// Copy of overyondr marketing-request-portal public/js/shared/holidays.js (keep the two the same): Yondr's working days.
// Yondr's working days (owner, 28 Dec 2026): Monday to Friday, except the US federal holidays and the week between
// Christmas and New Year (25 December to 1 January, all off). Used for every working-day sum in the portal: timelines
// (schedule.js), due-date suggestions and reminders (catalog.js addBusinessDays / businessDaysBetween).
//
// Federal holidays (5 U.S.C. 6103): New Year's Day, Martin Luther King Jr. Day (3rd Monday of January), Washington's
// Birthday (3rd Monday of February), Memorial Day (last Monday of May), Juneteenth (19 June), Independence Day (4 July),
// Labor Day (1st Monday of September), Columbus Day (2nd Monday of October), Veterans Day (11 November), Thanksgiving
// (4th Thursday of November), Christmas Day. A fixed-date holiday on a Saturday is observed on the Friday before, on a
// Sunday the Monday after.

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
/** The nth weekday (0 = Sunday) of a month; n = -1 for the last one. */
function nthWeekday(y, m, weekday, n) {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return ymd(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return ymd(y, m, lastDay - ((last - weekday + 7) % 7));
}
/** A fixed date, moved to the observed weekday when it falls on a weekend. */
function observed(y, m, d) {
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const t = new Date(Date.UTC(y, m - 1, d + (wd === 6 ? -1 : wd === 0 ? 1 : 0)));
  return t.toISOString().slice(0, 10);
}

const cache = new Map();
/** The federal holidays (as observed) of a year, as YYYY-MM-DD strings. */
export function federalHolidays(y) {
  if (cache.has(y)) return cache.get(y);
  const set = new Set([
    observed(y, 1, 1),
    nthWeekday(y, 1, 1, 3),
    nthWeekday(y, 2, 1, 3),
    nthWeekday(y, 5, 1, -1),
    observed(y, 6, 19),
    observed(y, 7, 4),
    nthWeekday(y, 9, 1, 1),
    nthWeekday(y, 10, 1, 2),
    observed(y, 11, 11),
    nthWeekday(y, 11, 4, 4),
    observed(y, 12, 25),
    // New Year's Day of the next year observed on 31 December (when 1 January is a Saturday).
    observed(y + 1, 1, 1),
  ]);
  cache.set(y, set);
  return set;
}

/** Is this date (YYYY-MM-DD) a Yondr working day? */
export function isWorkingDay(s) {
  const d = new Date(`${s}T12:00:00Z`);
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const [y, m, day] = s.split('-').map(Number);
  // The week between Christmas and New Year: 25 December to 1 January.
  if ((m === 12 && day >= 25) || (m === 1 && day === 1)) return false;
  return !federalHolidays(y).has(s);
}

/** Why a date isn't a working day, in words (for the page and tests), or '' when it is one. */
export function closedReason(s) {
  if (isWorkingDay(s)) return '';
  const d = new Date(`${s}T12:00:00Z`);
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return 'Weekend';
  const [, m, day] = s.split('-').map(Number);
  if ((m === 12 && day >= 25) || (m === 1 && day === 1)) return 'Christmas to New Year';
  return 'Federal holiday';
}
