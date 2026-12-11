// Recurring tasks. Shared by the Worker (which creates the next one) and the browser (which describes the rule).
//
// A rule is a small JSON object:
//   { freq: 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly', interval: 1–99, days?: [0–6] (weekly; 0 = Sunday),
//     anchor?: 1–31 (monthly/yearly: the day of the month) }
// When a recurring task is completed, the next one is created ONCE (the completed task remembers it in recur_next_id),
// due on nextDue(rule, due). With no due date, the next one counts from the day it was completed.
import { addDays, addMonths, fromIso, isIsoDate, weekday } from './dates.js';

export const FREQS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'];

/** The rule cleaned up, or null when it isn't a usable rule. */
export function cleanRule(r) {
  if (!r || typeof r !== 'object' || !FREQS.includes(r.freq)) return null;
  const interval = Math.max(1, Math.min(99, Math.floor(Number(r.interval) || 1)));
  const out = { freq: r.freq, interval };
  if (r.freq === 'weekly') {
    const days = [...new Set((Array.isArray(r.days) ? r.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (days.length) out.days = days;
  }
  // Monthly/yearly: the day of the month to come back to (Jan 31 → Feb 28 → Mar 31, not Mar 28).
  const anchor = Math.floor(Number(r.anchor));
  if ((r.freq === 'monthly' || r.freq === 'yearly') && anchor >= 1 && anchor <= 31) out.anchor = anchor;
  return out;
}

/** The due date of the next task in the series, after `from` ("YYYY-MM-DD"). */
export function nextDue(rule, from) {
  const r = cleanRule(rule);
  if (!r || !isIsoDate(from)) return null;
  switch (r.freq) {
    case 'daily': return addDays(from, r.interval);
    case 'weekdays': {
      let d = addDays(from, 1);
      while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
      return d;
    }
    case 'weekly': {
      if (!r.days) return addDays(from, 7 * r.interval);
      // The next listed weekday later this week; otherwise the first listed day `interval` weeks on.
      const wd = weekday(from);
      const later = r.days.find((d) => d > wd);
      if (later != null) return addDays(from, later - wd);
      const sunday = addDays(from, -wd);
      return addDays(sunday, 7 * r.interval + r.days[0]);
    }
    case 'monthly': return addMonths(from, r.interval, r.anchor || fromIso(from).getUTCDate());
    case 'yearly': return addMonths(from, 12 * r.interval, r.anchor || fromIso(from).getUTCDate());
    default: return null;
  }
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Every week on Mon, Thu", "Every 2 months", "Every weekday". */
export function describeRule(rule) {
  const r = cleanRule(rule);
  if (!r) return '';
  if (r.freq === 'weekdays') return 'Every weekday';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
  const base = r.interval === 1 ? `Every ${unit}` : `Every ${r.interval} ${unit}s`;
  return r.days ? `${base} on ${r.days.map((d) => DAY_NAMES[d]).join(', ')}` : base;
}
