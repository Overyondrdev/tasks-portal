# Yondr Tasks: linked tools (Marketing Requests, Asset Library)

The integrations with the other Yondr tools. Slack and Google Calendar (for the IT admin) are in
[INTEGRATIONS.md](INTEGRATIONS.md).

Two integrations, approved by the owner (Dec 2026). Code: `src/integrations/` (server), `public/js/integrations.js`
(page). Both build on the linked-item contract in docs/SPEC.md "Linked items". Tests: `test/integrations.test.js`.

## 1. Marketing Requests → Tasks

**When a request is approved** in Marketing Requests (by its approver, or automatically when its type needs no
approval), it becomes a **project** here:

| What | Where it goes |
| --- | --- |
| Workspace | Settings → Integrations (app owners and admins): `requests_workspace_id`. Not set: Requests waits and retries |
| Template | Settings → Integrations, one for every type (`requests_templates['*']`) and optionally per request type (`requests_templates[<type_id>]`); default Campaign launch. Built-in or a saved template of that workspace |
| Name, due date | the request's title and due date (project due date, and the Deliver task's) |
| Brief | read only, folded at the top of the project: **Brief from Marketing Requests** (label/value lines as approved) |
| Files | links only: a request file opens in Marketing Requests (its own permission check); an Asset Library reference opens in the library. Also linked items on the Deliver task (`file`, `asset`), with the request itself (`request`) |
| People | first assignee = project Admin and assignee of **Deliver: <title>** (top, high priority); other assignees = Members and collaborators; requester = Viewer and collaborator on the Deliver task; approver = recorded as the creator, Viewer |

A later assignment in Requests (Assign, Start work, the type's default owner) is sent again and joins the same project.

**Steps (the marketing task framework, owner 28 Dec 2026).** When Requests sends `steps` (its flows.js, planned from the
team's workload), the project gets the request's own steps instead of a template: one task per step in a section per
team (Product / Growth / Brand Marketing, Requester and outside), each with its person, start and due date. Each step is
"blocked by" the one before, so finishing it tells the next person it's their turn (the unblocked alert); only the first
step's person (and the Deliver task's) hears at creation (`quiet` on the others). Requester and outside steps go to the
owner (the first assignee), who chases them; the owner becomes the project owner and gets the overdue alerts too. A step
with `escalate_to` (its team's lead, a project member so they can take or hand off a step) tells that lead once when it is 3 working days late (working days: no weekends, US federal holidays or 25 Dec–1 Jan; `src/holidays.js`, a copy of Marketing Requests' `public/js/shared/holidays.js`) (`task_escalations`,
`leadEscalations` in src/jobs.js, an `overdue` Inbox item). Resumable and race-safe: each step is claimed in
`request_step_tasks` before its task is made, so a retry or a second call at once adds only what is missing. Steps:
`[{ key, team: P|G|B|Q|X|L, title, detail?, assignee?, start_date?, due_date?, after?, escalate_to? }]` (`cleanSteps`).

**How it connects.** Requests calls over its `TASKS` service binding (production `yondr-tasks`, staging
`yondr-tasks-staging`) to the named entrypoint **`RequestsLink`** (`src/integrations/entrypoint.js`, exported from
`src/index.js`). Cloudflare routes the public hostname to the default export only, so a named entrypoint is reachable
**only** by a Worker with a binding to it: that is the trust, with no token or secret.

- `POST /link/requests` `{ link_id, request_ref, title, url, type_id, type_name, due_date, requester, approver,
  assignees[], brief[{label,value}], files[{kind: file|library, name, url, asset_id?}] }` → `201 { project_id,
  created: true, url }`, or `200 { …, created: false }` for a request it already has (same project, new people and
  files added). `409 { code: 'not_configured' }` until a workspace is chosen; Requests retries.
- `GET /link/requests/<link_id>/status` → `{ project_id, complete, percent, completed_at }` (no titles, no people).
- `POST /link/requests/<link_id>/state` `{ state: delivered | accepted | closed | cancelled | reopened, at?, by? }` →
  `{ project_id, state, changed }` (404 `{ code: 'no_link' }` for a link it doesn't have): the request's own state changed in Requests (see "Delivered back" below).
- Anything else through the entrypoint goes to the normal app unchanged (sign-in, CSRF, roles).

**Why Worker to Worker for creation, not the approver's own session** (the brief allowed either, with a reason): the
approver is usually the requester's manager, who is not in the marketing workspace here and could not create a project
there; and when Tasks can't be reached at the approval moment, Requests retries later from its cron or a page view,
when nobody's session is at hand. The owners and admins of Tasks decide where requests land; the approver is recorded.
The old person-path `POST /api/integrations/requests` (phase 1 seam) is unchanged.

**Idempotent.** Requests makes one random `link_id` per request (its `tasks_links`), stored here as
`projects.source_ref` (unique with `source = 'requests'`) and in `request_links`. Retries and re-sends answer with
the same project; a request number reused after a staging reset never picks up an old project.

**Progress back.** The request page in Requests shows a *Yondr Tasks* card: status (Planned / In progress / Complete /
Archived / Delivered / Cancelled), % done, done of total, next due date and **Open in Tasks**. Requests reads
`GET /api/integrations/requests/<link_id>/progress` **as the viewer** (their `yondr_session` forwarded over the
binding); 404 unless they can see the project here, and then the card shows the request's own status. Progress counts
the project's top-level tasks; the next occurrence of a recurring task doesn't keep a project open.

**Complete → "ready to deliver"** (decision): when every task is done, the request is marked *ready to deliver* and
its assignee is told (action needed); the request does **not** move to Delivered by itself. Delivery in Requests needs
the work (files or a link) and the requester's acceptance, which a finished task list doesn't carry; the assignee
confirms with Send for review or Mark delivered. If the project reopens, the mark is cleared.

**Delivered back** (Requests is the system of record for the request): when a request is delivered, accepted or
closed, cancelled, or reopened there, Requests tells Tasks (`POST /link/requests/<link_id>/state`, queued and retried
like creation; idempotent). Delivered (accepted and closed count the same): the Deliver task is done, the request link
on it reads *Delivered*, the brief and the progress say **Delivered** (never "Planned · 0 of 13" any more). Other open
tasks are never closed silently: the project's admins get one Inbox item (`request_delivered`) asking them to close them
or archive the project. Cancelled: the project is archived (restore it from the archive). Reopened: the mark goes, and a
project archived because of the cancellation comes back. Every change is audited (`integration.requests.state`) and is
a line in the Deliver task's activity. Stored in `request_links.request_state` / `request_state_at` /
`request_archived_at` (SCHEMA_VERSION 4).

**Settings → Integrations when Requests can't be asked**: the request types are the ones linked requests had, one per
type with its latest name, under a "Couldn't reach Marketing Requests" note with Try again.

**Tasks unreachable**: the approval still succeeds; Requests queues the creation and retries (1, 5, 15, 60 minutes,
then hourly; failed after 24 tries, with a note for leads), never duplicating (link_id).

## 2. Asset Library reviews on tasks

A task can link to an **Asset Library asset**: paste its link (`https://assets.overyondrdev.com/a/<id>/…`) or pick
from recent assets the person can see there (**Link an asset** in the task's *Asset Library* section). It is a linked
item (`type: 'asset'`, `ref_id` = the asset id). The section shows the thumbnail (proxied:
`/api/integrations/assets/<id>/thumb`), the version (v2 of 3), the review state (In review / Changes requested /
Approved), the comment count, and **Review in Asset Library** (the asset page's review viewer, `#review`).

Read over the `ASSETS` service binding (production `yondr-asset-library`, staging its twin) **as the person** (only
their `yondr_session` is forwarded): asset-library `GET /api/linked/assets/<id>` and `GET /api/linked/assets?q=`
(asset-library README "Yondr Tasks: linked assets"). The library answers only what that person may see there and never
gives a download URL for anything unpublished; it takes the review state from the feedback tool (where the review
lives), asked as the same person, or else from its own workflow.

**The review result moves the task**:

| Result (for the asset's current version) | The task |
| --- | --- |
| Approved | moves to **Done**, activity line "Asset Library review: Approved (v3) on …, so it moved the task to Done" |
| Changes requested | moves back to **Doing**; its assignee gets an Inbox item ("Asset Library review asked for changes") |

- **When**: on view, as whoever looks: opening the task, the task panel's 20-second refresh while it is open
  (`GET /api/tasks/:id/assets`, at most every 15 s per task in the page). The actor is "Asset Library".
- **Never loops**: each review result (state, version, time) moves a task at most once (`asset_watch.applied`, claimed
  atomically); moving the task makes no new review result.
- **Never over a person**: if someone moved the task's status after the result, it stays where they put it (and that
  result is used up). Results from before the link was made don't count (the link records the state it saw).
- **An approval of an older version** (a newer version was uploaded since) doesn't count.
- **No scheduled check** (decision): the review state lives in the feedback tool, which answers only for a signed-in
  person, and this Worker holds nobody's session; the existing cron therefore has nothing it may ask. Option for the
  owner: a binding-only entrypoint in yondr-feedback (no secret) answering an asset's review state, which the existing
  15-minute cron could then check unattended.

## Staging

`env.staging` binds `yondr-asset-library-staging` and `yondr-marketing-requests-staging`. So that the other twins'
fictional people can use the integrations end to end, the staging twin also accepts their test sessions (public keys
`STAGING_REQUESTS_TEST_JWK`, `STAGING_FEEDBACK_TEST_JWK`; only their listed people; `src/integrations/staging-peers.js`;
never in production, `scripts/staging-rules.mjs`).
