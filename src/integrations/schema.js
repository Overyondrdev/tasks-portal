// Tables for the integrations (src/integrations/*; docs/SPEC.md "Integrations"). Part of the one schema: src/schema.js
// spreads INTEGRATION_SCHEMA into SCHEMA, so the same SCHEMA_VERSION rules apply. Additive and idempotent only.
export const INTEGRATION_SCHEMA = [
  // A Marketing Requests request that became a project here (./requests.js). link_id is Requests' idempotency key for
  // the request (also projects.source_ref with source 'requests'); the brief and the file links are what the request
  // said when it was approved (or last re-sent), shown read-only on the project.
  `CREATE TABLE IF NOT EXISTS request_links (
    link_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    request_ref TEXT NOT NULL,
    request_url TEXT,
    type_id TEXT,
    type_name TEXT,
    deliver_task_id TEXT,
    brief TEXT NOT NULL DEFAULT '[]',          -- JSON [{ label, value }]
    files TEXT NOT NULL DEFAULT '[]',          -- JSON [{ kind: file | library, name, url, asset_id? }]
    requester TEXT,
    approver TEXT,
    assignees TEXT NOT NULL DEFAULT '[]',      -- JSON [email]
    due_date TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS request_links_project ON request_links(project_id)`,
  // Asset Library review results applied to a task (./assets.js): one row per task and asset. `seen` = the last review
  // result read (state:version:at); `applied` = the last one that moved the task. A result moves the task at most once,
  // and never if a person moved the task after that result (no loops, no overriding people).
  `CREATE TABLE IF NOT EXISTS asset_watch (
    task_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    linked_at TEXT NOT NULL,
    linked_by TEXT NOT NULL,
    seen TEXT,
    seen_at TEXT,
    applied TEXT,
    applied_at TEXT,
    PRIMARY KEY (task_id, asset_id)
  )`,
  `CREATE INDEX IF NOT EXISTS asset_watch_asset ON asset_watch(asset_id)`,
];
