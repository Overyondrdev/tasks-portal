// Fractional ranks: the order of tasks, sections and checklist items. Shared by the Worker and the browser.
//
// A rank is a short string of base-62 digits ('0'–'9', 'A'–'Z', 'a'–'z', which sort the same way as plain string
// comparison). Moving an item writes ONE row: its new rank sits between its new neighbours' ranks, so nothing else is
// renumbered and two people reordering different items never overwrite each other. A rank never ends in '0', so
// there is always room between any two ranks. Equal ranks (two people dropped into the same gap at the same moment)
// are tie-broken by id wherever lists are sorted.

export const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const RANK_RE = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

export const isRank = (r) => typeof r === 'string' && r.length > 0 && r.length <= 64 && RANK_RE.test(r);

/**
 * A rank strictly between `a` and `b`. `a` = null means "before everything", `b` = null "after everything".
 * Throws if a >= b.
 */
export function rankBetween(a, b) {
  const lo = a == null ? '' : a;
  if (a != null && !isRank(a)) throw new Error(`bad rank ${a}`);
  if (b != null && !isRank(b)) throw new Error(`bad rank ${b}`);
  if (b != null && lo >= b) throw new Error(`rank ${a} is not before ${b}`);
  // Appending (the most common move): step up the first digit that can go up, so keys grow by one character only
  // every ~60 appends instead of every few.
  if (b == null) {
    for (let i = 0; i < lo.length; i++) { const d = DIGITS.indexOf(lo[i]); if (d < BASE - 1) return lo.slice(0, i) + DIGITS[d + 1]; }
    return lo + DIGITS[BASE / 2];
  }
  // Prepending: step down the first digit that can go down (never to a trailing '0').
  if (a == null) {
    for (let i = 0; i < b.length; i++) { const d = DIGITS.indexOf(b[i]); if (d > 1) return b.slice(0, i) + DIGITS[d - 1]; }
  }
  let out = '';
  let hiOpen = false; // once we step below b's digit, the upper bound no longer limits the remaining digits
  for (let i = 0; ; i++) {
    const da = i < lo.length ? DIGITS.indexOf(lo[i]) : 0;
    const db = hiOpen ? BASE : (i < b.length ? DIGITS.indexOf(b[i]) : 0);
    if (da === db) { out += DIGITS[da]; continue; }
    const mid = Math.floor((da + db) / 2);
    if (mid > da) return out + DIGITS[mid];
    // db = da + 1: keep a's digit and look for room further on, with no upper limit any more.
    out += DIGITS[da];
    hiOpen = true;
  }
}

export const rankAfter = (last) => rankBetween(last == null ? null : last, null);
export const rankBefore = (first) => rankBetween(null, first == null ? null : first);

/** `n` evenly spread ranks (for a new list, or re-spreading one that grew long keys). */
export function spreadRanks(n) {
  const out = [];
  let prev = null;
  for (let i = 0; i < n; i++) { prev = rankBetween(prev, null); out.push(prev); }
  return out;
}

/** Sort helper: by rank, then id (stable tie-break for equal ranks). */
export const byRank = (x, y) => (x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : String(x.id) < String(y.id) ? -1 : String(x.id) > String(y.id) ? 1 : 0);

/**
 * The rank for an item dropped at `index` into `list` (sorted by rank, WITHOUT the moved item).
 */
export function rankAt(list, index) {
  const i = Math.max(0, Math.min(index, list.length));
  const before = i > 0 ? list[i - 1].rank : null;
  const after = i < list.length ? list[i].rank : null;
  if (before != null && after != null && before >= after) return rankBetween(before, null); // equal ranks: go after
  return rankBetween(before, after);
}
