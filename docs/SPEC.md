# Yondr Tasks: product spec (phase 1)

**Job:** the Yondr marketing team plans projects and runs its day in one place, sees what needs them, and works
together on tasks, without the tool getting in the way.

**Posture:** a tool people live in all day (dense, fast, keyboard-friendly), but calm: simple by default, power
features one step away. Floor width 375 px. Installable as a desktop app from Chrome.

## Principles (decided with the design and engineering councils)

1. **One truth, many views.** Board, List, Calendar and Timeline are the same tasks; a change in one is the change
   everywhere. Status and completion are one fact (Done = completed).
2. **My Tasks is home.** Everything assigned to you, in every project, grouped Overdue / Today / Next 7 days / Later.
3. **Alerts are earned.** The Inbox is the single place; only things that concern you directly; one row per task
   (bundled); email only when something needs you and you haven't seen it in the app.
4. **Drag everything, and never only drag.** Pointer (mouse, pen, touch) and a keyboard alternative on every
   draggable thing (Space, arrows, Space; Escape cancels), announced to screen readers.
5. **Optimistic and forgiving.** Changes show at once and roll back with a message if refused; Undo on completing and
   trashing; nothing is ever hard-deleted.
6. **Calm visuals.** Yondr UI tokens (handbook 13): paper surfaces, forest sidebar, lichen for the one accent.

## Data model

```
workspace ─┬─ workspace_members (owner | admin | member | guest)
           └─ project ─┬─ project_members (admin | member | viewer)
                       ├─ section (ordered: rank)          board columns (by section) and list groups
                       └─ task ─┬─ subtasks (task.parent_id, one level)
                                ├─ checklist_items (ordered)
                                ├─ task_followers (= collaborators)
                                ├─ task_tags, task_deps ("blocked by"), attachments (R2), comments → reactions
                                └─ activity (append-only history)
notifications (the Inbox; one unread row per person and task) · prefs · saved_filters · notify_log · jobs · roles · audit
```

- **Task fields:** title, description (plain text with **bold**, *italic*, lists, links, @mentions; rendered with
  escaping, no rich editor), assignee, collaborators, start date, due date (calendar days, not instants), priority
  (none/low/medium/high/urgent), status (To do/Doing/Review/Done), tags, attachments, dependencies, recurrence.
- **Ordering:** fractional ranks (base-62 strings, `public/js/rank.js`). A move writes one row, so two people
  reordering never overwrite each other; appends grow keys by one character per ~60 items.
- **Recurrence:** `{ freq: daily | weekdays | weekly | monthly | yearly, interval, days?, anchor? }`. Completing a
  recurring task creates the next one exactly once (claimed with `recur_next_id`), copying tags, collaborators and a
  fresh checklist. Monthly keeps its day (Jan 31 → Feb 28 → Mar 31).
- **Timeline-ready:** start and due dates on every task; the timeline is in phase 1 (move and resize by drag or keys).
- **Personal list:** quick add with no project goes to your own private list (a personal project only you can see).
- **Nothing is hard-deleted:** tasks, projects, comments and files go to the trash (`trashed_at`) or are archived;
  only link rows (tags, followers, dependencies, reactions, memberships, roles) are removed. `npm run check` enforces it.

## Roles (enforced in the Worker, `src/access.js`)

| Level | Can |
| --- | --- |
| view | read, comment, react, follow |
| edit | + create, change, move, complete and trash tasks, sections, checklists, files |
| manage | + project settings, members, archive/trash the project, save it as a template |

- Workspace **owner/admin** → manage every project in the workspace (private ones too); manage members.
- Workspace **member** → edit every non-private project; create projects.
- Workspace **guest** → only projects they're added to, at their project role (viewer by default).
- Project role adds to that (admin = manage, member = edit, viewer = view).
- App roles (`roles` table, `OWNER_EMAILS`, and Yondr Ops): **owner** = everything everywhere; **admin** = create
  workspaces and manage any workspace's members. Anyone signed in can start a workspace.
- Can't see it = 404 (never a hint it exists). An assignee or collaborator must be able to see the project.

## Alerts

| Kind | Who | Email? |
| --- | --- | --- |
| assigned | the new assignee | yes, if unread after 10 min |
| mentioned | people @mentioned who can see the task | yes, if unread after 10 min |
| comment | collaborators (never also as "mentioned") | no |
| due_soon / overdue | the assignee, once per task and due date, in their time zone | no (digest) |
| unblocked | the assignee, when the last task theirs waited for is done | no |
| completed | the person who created it and gave it to someone else | no |

- Never about your own actions. One unread row per person and task: new events merge into it atomically (an upsert on
  a partial unique index), showing the newest first ("Mo mentioned you · 3 updates").
- Opening the task reads it, which cancels its pending email. Emails are bundled per person per run, wait for quiet
  hours to end (default 7 pm–8 am, own time zone) and are off until `RESEND_API_KEY` is set. Daily digest opt-in.
- Per-person settings: email on/off, digest and its hour, quiet hours, time zone, kinds to leave out (never assigned or
  mentions), browser notifications (opt-in, only while the app is open). App badge shows the unread count.

## Presence-lite

Polling, not WebSockets: an open project asks `GET /api/projects/:id/changes?since=` every 15 s (only while the page
is visible), an open task every 20 s. Changed cards flash "Updated by Mae just now". Indexed queries, one round trip,
no new moving parts. **Durable Objects are not needed** at this scale (one team, tens of projects); they'd be justified
only for live cursors or sub-second co-editing, which the brief doesn't ask for.

## Views

- **Board:** columns by Status (default for blank projects) or by Section (templates); drag between and within
  columns; Done hides into "N done · show" in section boards; + Add task per column; add a section.
- **List:** grouped by section; inline name, assignee (directory picker), due date, priority, status; drag the grip.
- **Calendar:** month/week (week on phones); drag a task to another day; "No date" tray to schedule.
- **Timeline:** six weeks; drag to move, drag the ends to resize; arrow keys move, Shift+arrows change the due date.
- **Filters:** search pill, one-click Assigned to me / Due this week / Overdue, More (assignee, priority, tag, show
  completed), state in the URL, **Save filter** → sidebar.

## Everywhere

- **Quick add** (`Q`): "Book the venue next fri #events !high" → title, due date, tag, priority (preview shown).
- **Command palette** (`Ctrl/Cmd+K`): go to My Tasks/Inbox/projects, find tasks, create a task from what you typed.
- Shortcuts: `/` filter, `?` help, `G I` Inbox, `G M` My Tasks, `Esc` closes.
- **Onboarding:** empty states that teach; a five-step tour on the first visit (again from Help/Settings); Help page;
  sample data on staging.
- **Templates:** Campaign launch, Event, Content calendar (structure only, relative dates), plus "Save as template".

## Installable app (PWA)

Manifest (Yondr icon, maskable, shortcuts), a service worker that caches **only the app shell** of each build
(network-only for `/api/`, `/files/`, `/__staging`; never stores a redirect or a non-200), so warm loads paint at once
and no one ever sees another person's data from a cache. Install offered once: a sidebar tip (dismissable), plus a card
in Help and Settings. App badging for unread Inbox items.

## Integration seam: Marketing Requests → project (designed, not wired)

`POST /api/integrations/requests`, called later by the requests Worker over a service binding **as the approver**
(their own session; CSRF accepts the requests origin on this one path):

```json
{ "request_ref": "MR-1042", "title": "Spring flyer", "summary": "…", "url": "https://requests.overyondrdev.com/…",
  "requester": "<email>", "assignee": "<email>", "due_date": "2027-01-15", "type_id": "flyer", "workspace_id": "…" }
```

Idempotent on `request_ref` (`projects.source = 'requests'`, unique index): a retry returns the same project. It makes
the project from the template mapped to the request type (setting `requests_templates`; default Campaign launch) in the
chosen workspace (setting `requests_workspace_id` or the body), adds the requester as Viewer and the assignee as
Member, and one high-priority task "Deliver: <title>" with the brief, link and due date. Answer:
`{ project_id, created, url }`. Not wired: needs the service binding, a settings UI for the two settings, and a
decision on which request statuses trigger it.

## Linked items (phase 2; the contract the integrations rely on)

A task can show items that live in another Yondr tool: a Marketing Request, an Asset Library asset or its review, a
feedback item. Yondr Tasks only **shows** them and links out; the other tool stays the source of truth.

**Shape** (returned as `links: [...]` on `GET /api/tasks/:id`, and as `links` counts on task cards):

```json
{ "id": "k3m9…", "task_id": "a7k2…", "type": "request", "ref_id": "MR-1042",
  "url": "https://requests.overyondrdev.com/r/MR-1042", "title": "Spring flyer", "status": "In review",
  "created_by": "<email>", "created_at": "…", "updated_at": "…" }
```

| Field | Rule |
| --- | --- |
| `type` | `^[a-z][a-z0-9_-]{1,30}$`. Known now: `request` (Marketing Requests), `asset` and `asset_review` (Asset Library), `feedback`. Unknown types are shown with a generic icon. |
| `ref_id` | the item's id in its own tool, `^[\w.:-]{1,80}$`. Unique per task with `type`: sending the same (`type`, `ref_id`) again **updates** that row (idempotent). |
| `url` | `https://` on `overyondrdev.com` or a subdomain only (anything else is refused); opened in a new tab. |
| `title` | ≤ 200 characters, plain text (escaped when shown). |
| `status` | optional, ≤ 40 characters, plain text shown as a small chip ("Approved", "Changes requested"). |

**Write** (needs edit rights on the task; CSRF as every change):
- `POST /api/tasks/:id/links` with `{ type, ref_id, url, title, status? }` → `201 { link }` (or `200` when it updated
  an existing one). Logged in the task's history (`linked`).
- `PATCH /api/links/:id` with `{ title?, status?, url? }` → `{ link }` (status changes are logged).
- `POST /api/links/:id/remove` → `{ ok }`. Soft: sets `removed_at` (nothing is hard-deleted); sending the same
  (`type`, `ref_id`) again brings it back.
- In-Worker (for code under `src/integrations/`): `import { upsertLink, updateLinkStatus } from '../links.js'`.
  `upsertLink(env, user, taskId, item)` applies the same checks as the API (the `user` must be able to edit the task);
  `updateLinkStatus(env, { type, ref_id, status, title? })` updates every task's link to that item (for status
  callbacks from the other tool; no user, no history noise beyond a `link_status` activity line per task).

Storage: table `task_links` (additive), unique index on (`task_id`, `type`, `ref_id`).

## Integrations (Marketing Requests, Asset Library reviews)

Wired: docs/INTEGRATIONS.md. An approved request becomes a project (workspace and template per request type in
Settings → Integrations; brief read only; file links; people) through the binding-only entrypoint `RequestsLink`,
idempotent per request; Requests shows progress as the viewer and marks the request "ready to deliver" when the
project is complete. A task can link Asset Library assets (linked items of type `asset`); an Approved review of the
current version moves the task to Done, Changes requested back to Doing (once per result, never over a person's move).
Alert kind `changes_requested` (the assignee; Inbox only, no email).

## Phase 2 (deferred)

Web Push (notifications with the app closed; needs VAPID keys), dependency arrows on the timeline, custom fields and
statuses per project, workload view, project status updates, moving tasks between projects, multi-select bulk edit,
import from Asana/Teamwork CSV, the requests wiring above, and Ops wiring.
