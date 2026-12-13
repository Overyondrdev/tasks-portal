// STAGING ONLY: a few of their own to-dos on each fictional person's board, the first time their board is made
// (src/myboard.js ensureBoard: on the staging reset's sample, or the first visit to an existing demo, which is never
// reset for it). Production and real people never get anything here: STAGING = "1" and a fictional person
// (./test-people.js) are both required.
import { TEST_PEOPLE, testPerson } from './test-people.js';
import { addDays, todayIn } from '../public/js/dates.js';
import { rankAfter } from '../public/js/rank.js';
import { newId, nowIso } from './util.js';

// col: 0 To do · 1 Doing · 2 Done. due: days from today. Realistic, small, personal: the work around the work.
const COMMON = [
  { title: 'Submit November expenses', col: 2 },
  { title: 'Clear the inbox before Friday', col: 0, due: 3, priority: 'low' },
];
const BY_ROLE = {
  owner: [
    { title: 'Prep notes for the Q1 planning offsite', col: 1, due: 2, priority: 'high', checklist: ['Last year’s results', 'Three big bets', 'Budget asks'] },
    { title: 'Book 1:1s with the team for January', col: 0, due: 6 },
    { title: 'Read the agency proposal', col: 0, due: 4, notes: 'Compare it with last year’s scope before the call.' },
  ],
  admin: [
    { title: 'Tidy the shared drive folders', col: 1, due: 1 },
    { title: 'Renew the stock photo licence', col: 0, due: 9, priority: 'medium' },
  ],
  member: [
    { title: 'Outline the January newsletter', col: 1, due: 2, checklist: ['Lead story', 'Two customer quotes', 'Events'] },
    { title: 'Collect quotes for the case study', col: 0, due: 5 },
  ],
  maker: [
    { title: 'Update my portfolio of recent work', col: 0, due: 10, priority: 'low' },
    { title: 'Export icons for the web team', col: 1, due: 1 },
  ],
  guest: [
    { title: 'Send the deck to the district lead', col: 0, due: 2, priority: 'high' },
  ],
  lead: [
    { title: 'Draft the launch retro questions', col: 0, due: 4 },
    { title: 'Write Dana’s mid-year feedback', col: 1, due: 3, priority: 'high', checklist: ['Wins', 'Growth areas', 'Next goals'] },
  ],
  designer: [
    { title: 'Try the new banner grid', col: 1, due: 2 },
    { title: 'Order sample prints for the booth', col: 0, due: 7, priority: 'medium' },
  ],
  copywriter: [
    { title: 'Build a list of headline formulas', col: 0, notes: 'Keep the ones that tested well in the spring emails.' },
    { title: 'Proofread the French copy once more', col: 1, due: 1, priority: 'high' },
  ],
  requester: [
    { title: 'Follow up with Lincoln Unified', col: 0, due: 1, priority: 'high' },
  ],
  manager: [
    { title: 'Prepare the board update slides', col: 1, due: 4, priority: 'high', checklist: ['Pipeline', 'Campaign results', 'Hiring'] },
    { title: 'Approve the January budget', col: 0, due: 6 },
  ],
};

export async function seedBoardDemo(env, user, board) {
  if (!env || env.STAGING !== '1') return;
  const person = testPerson(user.email);
  if (!person) return;
  const role = Object.keys(TEST_PEOPLE).find((k) => TEST_PEOPLE[k] === person);
  const { results } = await env.DB.prepare('SELECT id, rank FROM sections WHERE project_id = ? AND archived_at IS NULL ORDER BY rank').bind(board.project_id).all();
  const open = results.filter((s) => s.id !== board.done_section_id);
  if (!open.length || !board.done_section_id) return;
  const cols = [open[0].id, (open[1] || open[0]).id, board.done_section_id];
  const today = todayIn('America/Los_Angeles');
  const ts = nowIso();
  const email = person.email;
  // One batch (the staging reset makes ten boards; task by task it was too slow for the e2e reset's time limit).
  const stmts = [];
  let rank = null;
  for (const t of [...(BY_ROLE[role] || []), ...COMMON]) {
    const id = newId();
    const done = t.col === 2;
    rank = rankAfter(rank);
    stmts.push(env.DB.prepare(`INSERT INTO tasks (id, project_id, section_id, parent_id, title, description, assignee_email, due_date, priority, status, rank,
      completed_at, completed_by, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, board.project_id, cols[t.col], t.title, t.notes || '', email, t.due == null ? null : addDays(today, t.due), t.priority || 'none',
        done ? 'done' : 'todo', rank, done ? ts : null, done ? email : null, email, ts, ts, email));
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO task_followers (task_id, email, added_by, added_at) VALUES (?, ?, ?, ?)').bind(id, email, email, ts));
    stmts.push(env.DB.prepare("INSERT INTO activity (task_id, project_id, actor, action, detail, created_at) VALUES (?, ?, ?, 'created', '{}', ?)").bind(id, board.project_id, email, ts));
    let cr = null;
    for (const text of t.checklist || []) {
      cr = rankAfter(cr);
      stmts.push(env.DB.prepare('INSERT INTO checklist_items (id, task_id, text, done, rank, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)').bind(newId(), id, text, cr, email, ts));
    }
  }
  await env.DB.batch(stmts);
}
