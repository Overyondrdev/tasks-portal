// Pure rules shared by the Worker and the page (no DOM, no imports): custom fields per project, effort, channels,
// verticals and regions. The Worker validates with cleanFieldValue(); List filters and the API filter with
// matchFilter(); both always agree because it is the same code.

export const FIELD_TYPES = ['text', 'number', 'date', 'select', 'multi', 'person'];
export const FIELD_TYPE_LABEL = { text: 'Text', number: 'Number', date: 'Date', select: 'Pick one', multi: 'Pick several', person: 'Person' };
export const MAX_FIELDS = 20;
export const MAX_OPTIONS = 30;

/** Effort: a few sizes with points behind them (or any whole number of points). */
export const EFFORT_SIZES = [
  { key: 'S', points: 1 },
  { key: 'M', points: 3 },
  { key: 'L', points: 5 },
  { key: 'XL', points: 8 },
];
export function effortLabel(points) {
  if (points == null || points === '') return '';
  const s = EFFORT_SIZES.find((x) => x.points === Number(points));
  return s ? `${s.key} · ${points} ${Number(points) === 1 ? 'pt' : 'pts'}` : `${points} ${Number(points) === 1 ? 'pt' : 'pts'}`;
}
/** null (not sized), or a whole number of points from 0 to 99. Accepts 'S'/'M'/'L'/'XL' too. */
export function cleanEffort(v) {
  if (v === null || v === undefined || v === '') return null;
  const size = EFFORT_SIZES.find((x) => x.key === String(v).toUpperCase());
  if (size) return size.points;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : undefined;
}

/** Where a piece of content goes out (a built-in optional field on every task). */
export const CHANNELS = ['email', 'social', 'web', 'blog', 'print', 'event', 'pr', 'video', 'paid', 'other'];
export const CHANNEL_LABEL = { email: 'Email', social: 'Social', web: 'Website', blog: 'Blog', print: 'Print', event: 'Event', pr: 'PR', video: 'Video', paid: 'Paid ads', other: 'Other' };
/** The same verticals as the Asset Library (public/js/verticals.js there). */
export const VERTICALS = ['education', 'entertainment', 'commercial'];
export const VERTICAL_LABEL = { education: 'Education', entertainment: 'Entertainment', commercial: 'Commercial' };
export const REGIONS = ['americas', 'emea', 'apac', 'global'];
export const REGION_LABEL = { americas: 'Americas', emea: 'EMEA', apac: 'APAC', global: 'Global' };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/** A field definition from user input: { name, type, options } or throws Error(message). */
export function cleanFieldDef(b, { requireType = true } = {}) {
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 60) : '';
  if (!name) throw new Error('Name the field.');
  const type = b.type;
  if (requireType && !FIELD_TYPES.includes(type)) throw new Error('Pick a field type.');
  let options = [];
  if (type === 'select' || type === 'multi') {
    options = [...new Set((Array.isArray(b.options) ? b.options : []).map((o) => String(o || '').trim().slice(0, 40)).filter(Boolean))].slice(0, MAX_OPTIONS);
    if (!options.length) throw new Error('Add at least one choice.');
  }
  return { name, type, options };
}

/**
 * A value for a field, cleaned: the stored form (string, number, or list of strings), null to clear, or undefined when
 * it is not valid. `domains`: email domains a person field accepts.
 */
export function cleanFieldValue(field, v, { domains = ['overyondr.com'] } = {}) {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return null;
  switch (field.type) {
    case 'text': return typeof v === 'string' ? v.trim().slice(0, 500) || null : undefined;
    case 'number': { const n = typeof v === 'number' ? v : Number(String(v).trim()); return Number.isFinite(n) && Math.abs(n) < 1e12 ? n : undefined; }
    case 'date': return typeof v === 'string' && ISO.test(v) ? v : undefined;
    case 'select': return typeof v === 'string' && field.options.includes(v) ? v : undefined;
    case 'multi': {
      const list = (Array.isArray(v) ? v : [v]).map(String);
      return list.every((x) => field.options.includes(x)) ? [...new Set(list)] : undefined;
    }
    case 'person': {
      const e = String(v).trim().toLowerCase();
      return EMAIL.test(e) && domains.includes(e.split('@')[1]) ? e : undefined;
    }
    default: return undefined;
  }
}

/** How a value reads ("Approved", "3", "Jan 5", "A, B"). `nameOf` turns an email into a name. */
export function fieldText(field, v, nameOf = (e) => e) {
  if (v === null || v === undefined || v === '') return '';
  if (field.type === 'multi') return (Array.isArray(v) ? v : [v]).join(', ');
  if (field.type === 'person') return nameOf(v);
  if (field.type === 'number') return String(v);
  return String(v);
}

/**
 * Does a task's value match a filter? Filters are short strings (they live in the URL):
 *   text      words the value contains (any case)          "blue"
 *   number    ">=5", "<=5", ">5", "<5", "=5" or "5"
 *   date      "before:2027-01-01", "after:2026-12-01", "on:2026-12-10"
 *   select    the choice                                   "Approved"
 *   multi     a choice it has                              "Social"
 *   person    an email, or "me" (with `me`)
 *   any type  "*" = has a value, "-" = empty
 */
export function matchFilter(field, v, filter, { me = null } = {}) {
  const f = String(filter ?? '').trim();
  if (!f) return true;
  const empty = v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
  if (f === '*') return !empty;
  if (f === '-') return empty;
  if (empty) return false;
  switch (field.type) {
    case 'text': return String(v).toLowerCase().includes(f.toLowerCase());
    case 'number': {
      const m = f.match(/^(>=|<=|>|<|=)?\s*(-?\d+(?:\.\d+)?)$/);
      if (!m) return false;
      const n = Number(m[2]);
      const x = Number(v);
      return { '>=': x >= n, '<=': x <= n, '>': x > n, '<': x < n, '=': x === n }[m[1] || '='];
    }
    case 'date': {
      const m = f.match(/^(before|after|on):(\d{4}-\d{2}-\d{2})$/);
      if (!m) return v === f;
      return m[1] === 'before' ? v < m[2] : m[1] === 'after' ? v > m[2] : v === m[2];
    }
    case 'select': return v === f;
    case 'multi': return (Array.isArray(v) ? v : [v]).includes(f);
    case 'person': return v === (f === 'me' ? me : f.toLowerCase());
    default: return false;
  }
}
