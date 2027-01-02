// D1 schema for Yondr Tasks (its OWN database `yondr-tasks`, binding DB). Applied idempotently when the database is
// older than this code (SCHEMA_VERSION), so a fresh database needs no manual migration. The first request of each
// isolate reads one row (schema_meta) instead of running the whole DDL (the feedback tool's approach, 9 Dec 2026:
// per-isolate DDL made Ops' deep checks slow). Every change must be ADDITIVE and IDEMPOTENT (`IF NOT EXISTS`; new
// nullable columns via ADDED_COLUMNS). Never drop, rename or rewrite. Nothing is hard-deleted: tasks, projects,
// comments and attachments are archived or put in the trash (trashed_at) and can be restored.
import { sleep } from './util.js';
import { INTEGRATION_SCHEMA } from './integrations/schema.js';

// Bump SCHEMA_VERSION whenever SCHEMA or ADDED_COLUMNS change (test/schema.test.js fails until you do). It only ever
// goes up (a rollback never lowers it).
import { TOUR_TABLE } from './tour.js';
export const SCHEMA_VERSION = 15; // 15: task_followers.role (2 Jan 2027: contributors and followers); // 14: tasks.effort_source, effort_basis (31 Dec 2026: sizes learned from history); 12: people_lines, task_asks, project_removed (31 Dec 2026: hand-offs; staging first); 13: task_risks, task_asks.plan_due (dates from workload) // 6: tour_progress (13 Dec 2026); 7: email_queue, email_sent (20 Dec 2026); 8: board_places (21 Dec 2026); 11: task_escalations, request_step_tasks (28 Dec 2026; 9 and 10 were used on staging first)

export const SCHEMA = [
  // One row per key; schema_version = the SCHEMA_VERSION last applied in full.
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL)`,
  // App-wide roles (managed here and from Yondr Ops): owner (everything, every workspace) | admin (creates workspaces,
  // manages any workspace's members). Everyone else has no app role. Owners also come from the OWNER_EMAILS secret.
  `CREATE TABLE IF NOT EXISTS roles (email TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT, added_by TEXT NOT NULL, added_at TEXT NOT NULL)`,
  // Names we have seen (from the sign-in, or picked from the directory), so people show as names, not addresses.
  `CREATE TABLE IF NOT EXISTS people (email TEXT PRIMARY KEY, name TEXT, first_seen TEXT NOT NULL, last_seen TEXT)`,
  `CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT NOT NULL DEFAULT '{}')`,

  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  )`,
  // owner | admin | member | guest (guests see only the projects they are added to).
  `CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, email)
  )`,
  `CREATE INDEX IF NOT EXISTS workspace_members_email ON workspace_members(email)`,

  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'forest',
    privacy TEXT NOT NULL DEFAULT 'workspace',   -- workspace (every member) | private (project members only) | open (a workflow from a board: members can see it and join)
    default_view TEXT NOT NULL DEFAULT 'board',  -- board | list | calendar | timeline
    board_by TEXT NOT NULL DEFAULT 'status',     -- the board's columns: status | section
    owner_email TEXT,
    start_date TEXT,
    due_date TEXT,
    is_template INTEGER NOT NULL DEFAULT 0,      -- 1 = a workspace template (not shown with projects)
    is_personal INTEGER NOT NULL DEFAULT 0,      -- 1 = someone's own list behind My Tasks quick add
    source TEXT,                                 -- e.g. 'requests' (Marketing Requests)
    source_ref TEXT,                             -- the request's reference there
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT,
    trashed_at TEXT,
    trashed_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS projects_workspace ON projects(workspace_id, archived_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS projects_source ON projects(source, source_ref) WHERE source IS NOT NULL`,
  // admin | member | viewer (a guest/viewer reads and comments).
  `CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (project_id, email)
  )`,
  `CREATE INDEX IF NOT EXISTS project_members_email ON project_members(email)`,
  // Sections are the board's columns and the list's groups.
  `CREATE TABLE IF NOT EXISTS sections (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    rank TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS sections_project ON sections(project_id, rank)`,

  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    section_id TEXT,
    parent_id TEXT,                               -- a subtask's parent task
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    assignee_email TEXT,
    start_date TEXT,                              -- YYYY-MM-DD (timeline)
    due_date TEXT,                                -- YYYY-MM-DD
    priority TEXT NOT NULL DEFAULT 'none',        -- none | low | medium | high | urgent
    status TEXT NOT NULL DEFAULT 'todo',          -- todo | doing | review | done
    rank TEXT NOT NULL,                           -- order within its section (fractional, public/js/rank.js)
    recurrence TEXT,                              -- JSON rule (public/js/recur.js) or NULL
    series_id TEXT,                               -- recurring tasks of one series share it
    recur_next_id TEXT,                           -- the next task, once created (never twice)
    completed_at TEXT,
    completed_by TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    trashed_at TEXT,
    trashed_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id, section_id, rank)`,
  `CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks(assignee_email, completed_at, due_date)`,
  `CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_id)`,
  `CREATE INDEX IF NOT EXISTS tasks_updated ON tasks(project_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS tasks_due ON tasks(due_date, completed_at)`,
  // Collaborators: people who follow a task (replies and changes come to their Inbox). The assignee and the creator
  // follow automatically; anyone can follow or stop following.
  `CREATE TABLE IF NOT EXISTS task_followers (task_id TEXT NOT NULL, email TEXT NOT NULL, added_by TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (task_id, email))`,
  `CREATE INDEX IF NOT EXISTS task_followers_email ON task_followers(email)`,
  `CREATE TABLE IF NOT EXISTS task_tags (task_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (task_id, tag))`,
  `CREATE INDEX IF NOT EXISTS task_tags_tag ON task_tags(tag)`,
  // "Blocked by": task_id waits for blocked_by.
  `CREATE TABLE IF NOT EXISTS task_deps (task_id TEXT NOT NULL, blocked_by TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (task_id, blocked_by))`,
  `CREATE INDEX IF NOT EXISTS task_deps_blocker ON task_deps(blocked_by)`,
  `CREATE TABLE IF NOT EXISTS checklist_items (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    rank TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    done_by TEXT,
    done_at TEXT,
    archived_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS checklist_task ON checklist_items(task_id, rank)`,
  `CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    author_email TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT,
    trashed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS comments_task ON comments(task_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS reactions (comment_id TEXT NOT NULL, email TEXT NOT NULL, emoji TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (comment_id, email, emoji))`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    r2_key TEXT NOT NULL,
    uploaded_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    trashed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS attachments_task ON attachments(task_id)`,
  // A task's history (append-only): created, renamed, assigned, dates, status, moved, completed, attachments…
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT,
    project_id TEXT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS activity_task ON activity(task_id, id)`,

  // The Inbox. One UNREAD row per person and task: new events on the same task join it (bundling) instead of adding
  // rows. kinds = JSON list of what happened (assigned, mentioned, comment, due_soon, overdue, unblocked);
  // actors = JSON list of who did it. email_due_at: when an action-needed row may be emailed if still unread.
  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    recipient TEXT NOT NULL,
    task_id TEXT,
    project_id TEXT,
    kinds TEXT NOT NULL DEFAULT '[]',
    actors TEXT NOT NULL DEFAULT '[]',
    events INTEGER NOT NULL DEFAULT 1,
    last_kind TEXT,                          -- the newest event, shown first ("Mo mentioned you")
    last_actor TEXT,
    snippet TEXT NOT NULL DEFAULT '',
    action_needed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    read_at TEXT,
    archived_at TEXT,
    email_due_at TEXT,
    emailed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(recipient, archived_at, updated_at)`,
  `CREATE INDEX IF NOT EXISTS notifications_open ON notifications(recipient, task_id, read_at)`,
  `CREATE INDEX IF NOT EXISTS notifications_email ON notifications(email_due_at, emailed_at)`,
  // Bundling: at most one UNREAD row per person and task (src/inbox.js merges new events into it).
  `CREATE UNIQUE INDEX IF NOT EXISTS notifications_bundle ON notifications(recipient, task_id) WHERE read_at IS NULL AND archived_at IS NULL`,
  // What was already said once (due soon / overdue per task and date; emails), so nothing repeats.
  `CREATE TABLE IF NOT EXISTS notify_log (kind TEXT NOT NULL, recipient TEXT NOT NULL, ref TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (kind, recipient, ref))`,
  // Per-person alert settings (JSON; defaults in src/prefs.js).
  `CREATE TABLE IF NOT EXISTS prefs (email TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS saved_filters (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    workspace_id TEXT,
    name TEXT NOT NULL,
    query TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    archived_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS saved_filters_email ON saved_filters(email, archived_at)`,
  // Background jobs (due-soon/overdue alerts, delayed emails, digests): who last ran them, so they run once.
  `CREATE TABLE IF NOT EXISTS jobs (name TEXT PRIMARY KEY, ran_at TEXT NOT NULL)`,

  // ---------------------------------------------------------------- phase 2 (SCHEMA_VERSION 2)
  // Linked items: things that live in another Yondr tool (a request, an asset, its review), shown on a task
  // (docs/SPEC.md "Linked items"). One row per task, type and ref_id; removed = removed_at (never deleted).
  `CREATE TABLE IF NOT EXISTS task_links (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    type TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    removed_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS task_links_ref ON task_links(task_id, type, ref_id)`,
  `CREATE INDEX IF NOT EXISTS task_links_item ON task_links(type, ref_id)`,
  // Custom fields per project: text | number | date | select | multi | person. options = JSON list of choices.
  `CREATE TABLE IF NOT EXISTS custom_fields (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    rank TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS custom_fields_project ON custom_fields(project_id, archived_at)`,
  // A task's value for a field (JSON). Cleared = value NULL (the row stays).
  `CREATE TABLE IF NOT EXISTS task_field_values (task_id TEXT NOT NULL, field_id TEXT NOT NULL, value TEXT, updated_by TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (task_id, field_id))`,
  `CREATE INDEX IF NOT EXISTS task_field_values_field ON task_field_values(field_id)`,
  // Automations: one row per project and preset (src/automations.js). on = 1/0; config = JSON.
  `CREATE TABLE IF NOT EXISTS automations (project_id TEXT NOT NULL, preset TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, config TEXT NOT NULL DEFAULT '{}', updated_by TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (project_id, preset))`,
  // What a rule already did once (overdue alert per task and date, weekly tasks per date), so nothing repeats.
  `CREATE TABLE IF NOT EXISTS automation_runs (preset TEXT NOT NULL, project_id TEXT NOT NULL, ref TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (preset, project_id, ref))`,
  // Weekly project status updates: on_track | at_risk | off_track, a short note.
  `CREATE TABLE IF NOT EXISTS status_updates (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT,
    trashed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS status_updates_project ON status_updates(project_id, created_at)`,
  // Bulk edits, kept so they can be undone: before = JSON [{ id, fields… }] as they were.
  `CREATE TABLE IF NOT EXISTS bulk_ops (id TEXT PRIMARY KEY, actor TEXT NOT NULL, summary TEXT NOT NULL, before TEXT NOT NULL, created_at TEXT NOT NULL, undone_at TEXT)`,
  // Web Push subscriptions (opt-in, per browser). revoked_at when the person turns it off or the push service says gone.
  `CREATE TABLE IF NOT EXISTS push_subs (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    label TEXT,
    created_at TEXT NOT NULL,
    last_ok_at TEXT,
    revoked_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS push_subs_endpoint ON push_subs(endpoint)`,
  `CREATE INDEX IF NOT EXISTS push_subs_email ON push_subs(email, revoked_at)`,
  // AI help: answers cached per input hash; uses counted per person and day (src/ai.js).
  `CREATE TABLE IF NOT EXISTS ai_cache (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, output TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ai_usage (email TEXT NOT NULL, day TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (email, day))`,
  // Private calendar feeds (iCal): the SHA-256 of each person's secret link. Revoked = revoked_at.
  `CREATE TABLE IF NOT EXISTS cal_feeds (hash TEXT PRIMARY KEY, email TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS cal_feeds_email ON cal_feeds(email, revoked_at)`,

  // ---------------------------------------------------------------- integrations (SCHEMA_VERSION 3)
  // Marketing Requests projects and Asset Library review results: src/integrations/schema.js.
  ...INTEGRATION_SCHEMA,

  // ---------------------------------------------------------------- My board (SCHEMA_VERSION 5)
  // Each person's private board (src/myboard.js): one row per person, claimed with INSERT OR IGNORE so two first visits
  // at once make one board. project_id is a personal project (projects.is_personal = 1, only its owner can open it);
  // done_section_id is the column whose tasks count as done (moving a card there completes it).
  `CREATE TABLE IF NOT EXISTS personal_boards (email TEXT PRIMARY KEY, project_id TEXT NOT NULL, done_section_id TEXT, created_at TEXT NOT NULL)`,

  // My work (SCHEMA_VERSION 8, owner 21 Dec 2026): where a project task assigned to a person sits on their own board.
  // Only that person's view: the task itself stays in its project's section.
  `CREATE TABLE IF NOT EXISTS board_places (email TEXT NOT NULL, task_id TEXT NOT NULL, section_id TEXT NOT NULL, rank TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (email, task_id))`,
  // The marketing task framework (SCHEMA_VERSION 11, owner 28 Dec 2026): a request step's team lead, told once when the
  // step is LEAD_ESCALATION_DAYS working days late (src/jobs.js leadEscalations). sent_at: when they were told.
  `CREATE TABLE IF NOT EXISTS task_escalations (task_id TEXT PRIMARY KEY, email TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT)`,
  // Ask, don't assign (owner, 31 Dec 2026; src/lines.js, src/asks.js). Reporting lines as Marketing Requests last told us.
  `CREATE TABLE IF NOT EXISTS people_lines (email TEXT PRIMARY KEY, name TEXT, manager TEXT, department TEXT, marketing TEXT, refreshed_at TEXT NOT NULL)`,
  // A request to someone outside your reporting line to take a task (kind 'task'). Nothing is theirs until they accept.
  // due_date: when the asker needs it; plan_due (ADDED_COLUMNS, 13): when the person can really finish it (src/fit.js,
  // their workload), the date it gets when accepted. status: pending | accepted | declined | passed | withdrawn. Kept, never deleted.
  `CREATE TABLE IF NOT EXISTS task_asks (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    from_email TEXT NOT NULL,
    to_email TEXT NOT NULL,
    due_date TEXT,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT,
    answered_by TEXT,
    passed_from TEXT,
    created_at TEXT NOT NULL,
    answered_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS task_asks_to ON task_asks (to_email, status)`,
  `CREATE INDEX IF NOT EXISTS task_asks_task ON task_asks (task_id, status)`,
  // A task the daily workload check found will miss its due date (src/fit.js workloadRisks): flagged once per due date.
  `CREATE TABLE IF NOT EXISTS task_risks (task_id TEXT NOT NULL, due_date TEXT NOT NULL, finish TEXT NOT NULL, flagged_at TEXT NOT NULL, PRIMARY KEY (task_id, due_date))`,
  // An open workflow's owner removed this person: they can't see or rejoin it unless invited again.
  `CREATE TABLE IF NOT EXISTS project_removed (project_id TEXT NOT NULL, email TEXT NOT NULL, removed_by TEXT NOT NULL, removed_at TEXT NOT NULL, PRIMARY KEY (project_id, email))`,
  // Which task each request step became (src/integrations/requests.js addSteps), so a retry adds only what's missing.
  `CREATE TABLE IF NOT EXISTS request_step_tasks (link_id TEXT NOT NULL, step_key TEXT NOT NULL, task_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (link_id, step_key))`,
  // ---------------------------------------------------------------- the tour (SCHEMA_VERSION 6)
  // Which version of the tour each person has seen (src/tour.js, handbook 13 "Tours").
  TOUR_TABLE,

  // ---------------------------------------------------------------- the email rule (SCHEMA_VERSION 7; src/emailrule.js)
  // Emails waiting or sent: asks (right away, reminders) and mentions (10 minutes later, bundled). skipped says why
  // one was not sent (off | read | capped | resolved). Kept, never deleted.
  `CREATE TABLE IF NOT EXISTS email_queue (
    id TEXT PRIMARY KEY,
    recipient TEXT NOT NULL,
    kind TEXT NOT NULL,                      -- ask | mention
    event TEXT NOT NULL,                     -- the Inbox kind (review_request, changes_requested, assign_request, mentioned)
    task_id TEXT,
    project_id TEXT,
    actor TEXT,
    asked_by TEXT,
    snippet TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    due_at TEXT NOT NULL,
    sent_at TEXT,
    skipped TEXT,
    reminders INTEGER NOT NULL DEFAULT 0,
    reminded_at TEXT,
    resolved_at TEXT,
    overdue_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS email_queue_due ON email_queue(sent_at, skipped, due_at)`,
  `CREATE INDEX IF NOT EXISTS email_queue_task ON email_queue(task_id, kind, resolved_at)`,
  // Every email that went (one row per task in it): the one-per-task-per-hour limit and the daily mention cap.
  `CREATE TABLE IF NOT EXISTS email_sent (email_id TEXT NOT NULL, recipient TEXT NOT NULL, kind TEXT NOT NULL, task_id TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, day TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS email_sent_task ON email_sent(recipient, task_id, at)`,
  `CREATE INDEX IF NOT EXISTS email_sent_day ON email_sent(recipient, kind, day)`,
];

/** New nullable columns for existing tables: [table, column, type]. Added once, never removed. */
export const ADDED_COLUMNS = [
  // phase 2
  ['tasks', 'effort', 'INTEGER'],          // effort points (S 1 · M 3 · L 5 · XL 8, or any number); NULL = not sized
  ['tasks', 'publish_date', 'TEXT'],       // go-live / publish date (YYYY-MM-DD), the content calendar
  ['tasks', 'channel', 'TEXT'],            // where it goes out: email | social | web | blog | print | event | pr | video | paid | other
  ['projects', 'vertical', 'TEXT'],        // education | entertainment | commercial (as the Asset Library)
  ['projects', 'region', 'TEXT'],          // americas | emea | apac | global
  ['projects', 'status_day', 'INTEGER'],   // weekday (0 Sun … 6 Sat) the owner is reminded to post a status update
  ['people', 'team', 'TEXT'],              // the directory's team, as last picked (workload filter)
  ['notifications', 'pushed_at', 'TEXT'],  // when it went out as a desktop (Web Push) notification
  // integrations (SCHEMA_VERSION 4): the request's own state, told by Marketing Requests (src/integrations/requests.js
  // setRequestState): 'delivered' | 'cancelled', NULL while it is open. request_archived_at = when that archived the project.
  ['request_links', 'request_state', 'TEXT'],
  ['request_links', 'request_state_at', 'TEXT'],
  ['request_links', 'request_archived_at', 'TEXT'],
  // 13 (31 Dec 2026): when the person asked can really finish (src/fit.js); staging's version-12 table had none.
  ['task_asks', 'plan_due', 'TEXT'],
  // 14 (31 Dec 2026): where a task's size came from: 'learned' (src/learn.js: similar finished work) or 'set' (the
  // person doing it or their manager), and why ("6 similar tasks: usually about 2 working days").
  ['tasks', 'effort_source', 'TEXT'],
  ['tasks', 'effort_basis', 'TEXT'],
  // (2 Jan 2027) A task's people: 'contributor' (doing the work, with the assignee) or 'follower' (watching: sees it and its
  // updates, changes nothing). NULL = an older row, shown as a follower.
  ['task_followers', 'role', 'TEXT'],
]

async function addMissingColumns(db) {
  if (!ADDED_COLUMNS.length) return;
  const tables = [...new Set(ADDED_COLUMNS.map(([t]) => t))];
  const infos = await db.batch(tables.map((t) => db.prepare(`PRAGMA table_info(${t})`)));
  const have = new Map(tables.map((t, i) => [t, new Set(((infos[i] && infos[i].results) || []).map((c) => c.name))]));
  for (const [table, col, type] of ADDED_COLUMNS) {
    if (have.get(table).has(col)) continue;
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).run();
    } catch (e) {
      if (!/duplicate column/i.test(String(e && e.message))) throw e; // another isolate added it at the same moment
    }
  }
}

// Recorded last, only once everything before it succeeded. Never lowers it.
const RECORD_VERSION = `INSERT INTO schema_meta (key, value, updated_at) VALUES ('schema_version', ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  WHERE CAST(schema_meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)`;

/** The whole schema: tables, missing columns, then the version. */
export async function applySchema(db, version = SCHEMA_VERSION) {
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  await addMissingColumns(db);
  await db.prepare(RECORD_VERSION).bind(String(version), new Date().toISOString()).run();
}

/** The schema version stored in the database; 0 when there is none yet (or no schema_meta table). */
export async function storedVersion(db) {
  try {
    const row = await db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").first();
    const n = row ? parseInt(row.value, 10) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    if (/no such table/i.test(String(e && e.message))) return 0;
    throw e;
  }
}

/** One cheap read; the full DDL only when the database is older than this code. Exported for tests. */
export async function upgradeIfNeeded(db, { version = SCHEMA_VERSION, tries = 3, wait = sleep } = {}) {
  let have;
  for (let i = 1; ; i++) {
    try { have = await storedVersion(db); break; } catch (e) {
      if (i >= tries) throw e;
      await wait(150 * i * i);
    }
  }
  if (have >= version) return { applied: false, version: have };
  for (let i = 1; ; i++) {
    try { await applySchema(db, version); break; } catch (e) {
      if (i >= tries) throw e;
      await wait(150 * i * i);
    }
  }
  return { applied: true, version };
}

let ready = new WeakMap();
/** Once per isolate and database (concurrent first requests share one promise). Two isolates upgrading at once is safe. */
export function ensureSchema(db) {
  if (!ready.has(db)) ready.set(db, upgradeIfNeeded(db).catch((e) => { ready.delete(db); throw e; }));
  return ready.get(db);
}
/** For ordinary requests: a failed check logs and carries on (the next request tries again). */
export async function ensureSchemaSoft(db) {
  try { await ensureSchema(db); } catch (e) { console.error('schema check failed; serving anyway', e); }
}
/** For tests: forget that the schema was applied in this isolate. */
export function resetSchemaCache() { ready = new WeakMap(); }
