# Yondr Tasks: product spec (phases 1 and 2)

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
6. **Calm visuals.** The Yondr UI kit (handbook 13 "UI kit"; owner, 12 Dec 2026): the warm "A" look (page #FCFDF8, a
   light collapsible sidebar #F7F9F1), soft type with at most two weights, little text on screen, Lichen for the one
   accent, and everyone's Google photo (else first and last initials) wherever a person is shown.

## Data model

```
workspace ─┬─ workspace_members (owner | admin | member | guest)
           └─ project ─┬─ project_members (admin | member | viewer)
                       ├─ section (ordered: rank)          board columns (by section) and list groups
                       └─ task ─┬─ subtasks (task.parent_id, one level)
                                ├─ checklist_items (ordered)
                                ├─ task_followers (role: contributor | follower)
                                ├─ task_tags, task_deps ("blocked by"), attachments (R2), comments → reactions
                                └─ activity (append-only history)
notifications (the Inbox; one unread row per person and task) · prefs · saved_filters · notify_log · jobs · roles · audit
phase 2: task_links · custom_fields → task_field_values · automations → automation_runs · status_updates · bulk_ops
         push_subs · ai_cache · ai_usage · cal_feeds; personal_boards (SCHEMA_VERSION 5, My board); new columns tasks.effort/publish_date/channel,
         projects.vertical/region/status_day, people.team, notifications.pushed_at   (SCHEMA_VERSION 2)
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
- **My board:** everyone's own private board (see "My board" below). Quick add with no project goes there.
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
- **My board** is its owner's alone: workspace owners and admins, app admins and app owners get 404 for it and its
  tasks, like anyone else.
- Can't see it = 404 (never a hint it exists). An assignee or contributor must be able to see the project.
- **A task's people** (owner, 2 Jan 2027: "Contributors are people that are actually working on the ticket. The Requestor and
  the approvers of the task are shown and… people at different levels of the task can tag other people in the org so that
  others can watch and follow along with the progress but don't interfere with the actual work being done"): the task
  panel's **People** shows the **requester** (the Marketing Requests requester, else whoever asked for it in Tasks, else
  whoever made it for someone else), the **approvers** (Marketing Requests), the **contributors** (the assignee and the people
  helping do it) and the **followers**. Adding a contributor follows the reporting-line rule: yourself or someone in your line
  is added; anyone else gets a request to help (`task_asks` kind `help`: accept, pass on, decline; accepting makes them a
  contributor and never takes the task over). Anyone who can see the task, followers included, can add followers from
  anywhere at Yondr; a follower sees that one task read only (no edits, no comments) even without the project, hears about it
  in their Inbox, and can stop following. Only people who can edit the task remove others.

## Alerts

Email follows the platform's email rule (handbook 06 "Emails to people: one rule for every portal", owner's
decision 20 Dec 2026; `src/emailrule.js`): **an email has to need the person**; everything else is the Inbox only.

| Kind | Who | Email? |
| --- | --- | --- |
| review_request | someone given a task while it is in Review (by a person, or the "Moved to Review → approver" rule): review / approve it | **Asked to act**: right away, can't be switched off |
| changes_requested | the assignee, when the Asset Library review asked for changes | **Asked to act**: right away, can't be switched off |
| mentioned | people @mentioned who can see the task | **Mentioned**: 10 minutes later if still unread; 3+ = one email; on by default, can be switched off |
| assigned | the new assignee (outside Review: no reply needed) | no (Inbox; roundup if chosen) |
| comment | contributors and followers (never also as "mentioned") | no |
| following | someone added as a follower of a task (they watch it) | no |
| due_soon / overdue | the assignee, once per task and due date, in their time zone (overdue: also the project owner when its rule's option is on; on for request-step projects). A request step's team lead, once, at 3 working days late (`leadEscalations`) | no (roundup if chosen) |
| unblocked | the assignee, when the last task theirs waited for is done (for request steps: "your turn") | no |
| completed | the person who created it and gave it to someone else (and followers, if the project's rule says so) | no |
| status_due | a project's owner, on the weekly day they chose, when there's no status update that week (a project item, no task) | no |
| request_delivered | a project's admins, when its Marketing Request was delivered while tasks are still open: close them or archive the project (a project item, once per delivery) | no |
| ask_overdue | the person asked, when an ask is still open after its two reminders: shown as overdue | no |
| ask_unanswered | the person who asked, once, when their ask is still open after two reminders | no |

**Email limits** (tests: `test/email.test.js`): never about your own action; at most one email per task per person per
hour for mentions (later ones wait for the hour); asks are never held back by it (handbook PR #148), and a mention
still waiting on that task rides along in the ask's email; the same open ask is never sent twice; reminders only for asks, at most two
(after 2 and 5 working days, while the task still waits: still in Review and yours / changes still to make), then the
Inbox shows it overdue and the asker gets one note; at most 10 mention emails per person per day (the rest stay in the
Inbox); right-away mention emails wait for the person's quiet hours (asks don't). Reminders only on working days
8:00–18:00 Eastern.

**Email settings: each person chooses** (handbook 06; `src/prefs.js` `ask_mode`, `mention_mode`, `other_mode`,
`roundup_hour`, `roundup_day`, `roundup_workdays`; tests: `test/email-choices.test.js`):

| Kind | Choices (default first) |
| --- | --- |
| Asked to act | Email right away · Email twice a day (9:00 and 14:00 Eastern, working days; the slot's asks in one email). Never off |
| Mentioned | Email right away (10 minutes later, bundled) · Hourly roundup · Daily roundup · Weekly roundup · Off (Inbox only) |
| Everything else | Off (Inbox only) · Daily roundup · Weekly roundup (what's new in the Inbox, plus due today and overdue) |

Roundups: daily at an hour 8:00–18:00 Eastern (default 9:00), only on working days unless unticked; weekly on a day and
hour (default Monday 9:00); hourly at the top of the hour outside quiet hours. One email with everything since the last;
never empty; no separate emails for that kind; no hourly limit or daily cap (they are one email). Earlier settings map
over: "email me when something needs me" / Mentions off → Mentioned Off; daily digest at H → Everything else daily at
H (moved into 8–18). **Every email**: a subject naming
the task and what is needed ("Review: Spring webinar brief"), one button, a plain-text part, "You're getting this
because …", a link to Your profile → Email settings (`/profile#email`; the old `/settings#email` opens it too), `List-Unsubscribe` (+ `List-Unsubscribe-Post` one click for mentions
and the everything-else roundup, setting that kind to Off, through the signed `/email/unsubscribe`; asks: the link opens settings), From
tasks@overyondrdev.com, Reply-To the person who acted. Queue and log: `email_queue`, `email_sent`.

The project's automations switch three of these per project (on by default): `done_notify` (completed),
`unblocked_notify` (unblocked) and `overdue_alert` (overdue; option: also the project owner).

**Desktop notifications (Web Push, phase 2).** Opt-in per person and browser (Settings). Only action-needed items
(assigned, mentioned) still unread a minute later, never in quiet hours (they wait), nothing older than a day, one
bundled notification per person per run ("3 tasks need you"); a click opens the task or the Inbox. Sent by the jobs;
off until the VAPID secrets exist. Encryption is RFC 8291 with WebCrypto (`src/webpush.js`, tested against the RFC's
vector). **Slack DMs** (when Slack is connected, docs/INTEGRATIONS.md) replace the email for people who choose them:
same items, same timing.

- Never about your own actions. One unread row per person and task: new events merge into it atomically (an upsert on
  a partial unique index), showing the newest first ("Mo mentioned you · 3 updates").
- Opening the task reads it, which cancels its pending mention email. Email is off until `RESEND_API_KEY` is set
  (and `EMAIL_ENABLED` is "on").
- Per-person settings: **Email settings** (above), quiet hours, time zone, kinds to leave out of the Inbox (never assigned, mentions or asks), browser
  notifications (opt-in, only while the app is open). App badge shows the unread count.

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
- **Task panel:** a drawer beside the page (about 46 % of the window, at least 440 px; the page stays visible and
  usable), full screen on phones with Back; `?task=<id>` deep links, Escape closes, focus goes back where it was.
  Under the title, a compact two-column property area: Status, Assignee, Due date, Priority, Section; optional fields
  (start, effort, go-live, channel, repeats, waits for, collaborators, tags, custom fields) only when set, or from
  **+ Add field**. Then description, subtasks, checklist, files (when any; attach from the header), Asset Library, and
  **Comments / All activity**.

## Everywhere

- **Quick add** (`Q`): "Book the venue next fri #events !high" → title, due date, tag, priority (preview shown).
- **Command palette** (`Ctrl/Cmd+K`): go to My Tasks/Inbox/projects, find tasks, create a task from what you typed.
- Shortcuts: `/` filter, `?` help, `G I` Inbox, `G M` My Tasks, `Esc` closes.
- **Onboarding:** empty states that teach; a seven-step tour on the first visit (again from Help/Settings; any click
  elsewhere or going to another page ends it, and it never dims the page); for a workspace being set up, a **Set up
  <workspace>** card on My Tasks (first project from a template, invite the team, first task; ticks itself off,
  Hide); Help page; sample data on staging.
- **Templates:** Campaign launch, Event, Content calendar (structure only, relative dates), plus "Save as template".

## My board (owner request, 11 Dec 2026)

"Users should have their own board automatically where they can put their own tasks for them to work on. This should
be separate from any projects that they create or are a part of."

- **Everyone has one, automatically.** Made on the first visit (`GET /api/me`, `GET /api/board`, or a quick add with
  no project), once: `personal_boards` has one row per person, claimed with `INSERT OR IGNORE` in the same transaction
  that writes the board, so two first visits at once make one board (`src/myboard.js`). Stored as a personal project
  (`projects.is_personal = 1`); an earlier personal list (phase 1's "My own tasks") becomes the board, with its tasks
  (completed ones in Done).
- **Private.** Only its owner can open it or its tasks: not workspace owners or admins, not app admins or owners
  (`projectLevel` in `src/access.js`), so every other person gets 404, in search, Workload, the Content calendar, the
  calendar feed and the API. Its owner sees its tasks in their own Workload row and Content calendar.
- **Not a project.** Not in the sidebar's or the workspace's project lists, the Portfolio, templates, automations,
  custom fields, status updates or the Marketing Requests link; its settings are fixed (`PATCH` 400).
- **The board.** `/board`, under My Tasks in the sidebar (`G B`). Columns To do / Doing / Done (its sections), which its
  owner renames, adds, archives and moves left or right (each column's ⋯ menu). Drag cards between and within columns
  (pointer, touch, keyboard). Quick add per column, due date, priority, checklist, notes, start date, tags and repeat in
  the same task panel. **Done column = done:** a card moved there is completed, moved out is reopened; a task completed
  elsewhere moves to Done, reopened it goes back to the first column; a repeating card's next one waits in the first
  column. Archiving the Done column ends that rule.
- **Always yours.** No assignee field (every task is its owner's: the Worker refuses another assignee), no comments, no
  collaborators, no dependencies, no select-and-bulk-edit. Calm.
- **Connected where it helps.** My Tasks lists the board's open tasks in their Overdue / Today / Next 7 days / Later
  group, tagged "My board" (setting `board_in_my_tasks`, on by default; Settings, or the board's ⋯ menu). A card can be
  **moved into a project** (task ⋯ → Move to a project): it becomes a normal project task there, still assigned to its
  owner. Project tasks never move onto a board (`POST /api/tasks/:id/move` and bulk move refuse it).
- **Staging:** each fictional person's board starts with a few of their own to-dos (`src/board-demo.js`, only with
  `STAGING = "1"` and a fictional person), from the sample reset or, on a demo that is never reset, on their first visit.

## My work (owner feedback, 21 Dec 2026)

"When I click on my work, I need it to open a board like it does in Asana, not a side bar. When clicking to add a task,
can we have it expand so we can see all fields in a dialog box pop up? My board needs to house my personal tasks and the
tasks that I am responsible for in other projects. I can jump to other projects from my board and see the full project
with all the tasks there. I should be able to add tasks to my board for me without it needing to be a part of a
project."

- **My tasks opens the board.** `/my` goes to `/board` unless the person chose **List** on the List / My board switch
  (remembered per browser, `tasks.myView`); `G M` and the sidebar follow the same choice.
- **One board for all my work.** Besides its own cards, My board shows every project task assigned to its owner that
  they can see (open, plus completed in the last 7 days; not subtasks, not archived or trashed projects). Each card
  names its project with a link ("Spring campaign ›") that opens the project with all its tasks. The header counts them
  ("6 from 3 projects"). Other people never see them through it (the board stays private).
- **Where a project card sits is mine.** New ones start at the bottom of the first column, soonest due first. Dragging
  (or Space, arrows, Space) moves it on my board only (`board_places`: email, task, column, rank; `PUT /api/board/place`
  checks the task is assigned to me and the column is on my board); its project section never changes. Into the Done
  column completes the task (in its project too, through the normal task update, so its project's rules and alerts
  apply), out of Done reopens it; a task completed elsewhere shows in Done.
- **Tasks open as a dialog** on My work (board and list): centred over the page with a backdrop, Tab stays inside,
  Escape or the backdrop closes it; full screen on phones. Projects keep the side panel.
- **New task is a full dialog**: name (typing "fri #events !high" still fills the date, priority and tags), notes, where
  (My board, just me, by default, or a project I can edit), column or section, assignee (projects only), start and due
  dates, priority and tags. A My board column's "+ Add task" opens it with that column chosen. Personal tasks never need
  a project.

## Hand-offs: ask for help, pass the baton (owner, 31 Dec 2026)

"The main theme here is hand off the baton and ask for help when needed." People plan and track their own work, work
with whoever they like, and never put work on someone outside their reporting line.

- **The rule** (`src/asks.js`, enforced in the Worker): you can give work and set dates only for people under you in
  your reporting line (direct and indirect reports). For anyone else, picking them as the assignee **asks them for
  help** (`task_asks`): the task stays unassigned until they say yes. Nobody can change the dates on someone else's
  work (`dates_by_workload`) or take it off them, unless they're above them in their line.
- **Dates come from workload, never from people** (owner, 31 Dec 2026: "If something isn't going to make the deadline
  then the system should have found that first. The user making the time decision means that the system broke."):
  `src/fit.js` and `public/js/workload.js` (`schedule`, `fitFor`): each person works through their open tasks earliest
  due first at their weekly capacity (points, Workload), over working days (no weekends, US federal holidays or the
  Christmas–New Year week). Before work goes to anyone, the panel asks how big it is and when it's needed and shows
  when that person can really finish (`GET /api/fit`) and, if they can't make it, the marketing people who can. An
  accepted request is due on the date their workload gives then (`plan_due`); work given down the line too. **Daily
  workload check** (`riskCheck` in `src/jobs.js`, at most every 6 hours): a task anyone's queue will finish after its
  due date is flagged to their manager (`at_risk`, an ask, once per task and due date; `task_risks`).
- **Sizes and capacity are learned** (owner, 31 Dec 2026: "we should already know the capacity and the size of the
  task… learn their speed and workload based on turnaround times… most tasks are repeatable and we can learn from
  similar and repeat tasks"; `src/learn.js`). Turnaround = working days from Doing (else when it became theirs) to
  done, finished work of the last 180 days. **Size**: the same Marketing Requests step of the same request type first
  (repeat work), else tasks with a similar title (shared words ≥ 50 %); the person's own history when they have two or
  more. The median turnaround becomes points at their pace (days × weekly capacity / 5), stored as `effort_source =
  'learned'` with `effort_basis` ("3 similar tasks: usually about 2 working days"). Filled when work gets a person
  (new task, reassignment, request steps), on **I'll take it** (no size asked when there's history) and daily for
  anything still unsized. A size a person sets (`effort_source = 'set'`) always wins; nobody is asked for a size when
  there's history. **Capacity**: a manager's setting for the person, else what they really finish in a week (median
  of the last 8 weeks with work, 4 at least), else the workspace default; the plate says which
  (`capacity_source`). `GET /api/estimate?task=&who=` shows the estimate.
- **The expert sizes the work** (owner, 31 Dec 2026, a platform rule: "The expert will determine the effort and time.
  The managers will see the data and then determine if that is correct and therefore adjust the system."): only the
  person doing a task, or someone above them adjusting it, can set its effort (`maySize` in `src/asks.js`; otherwise
  400 `expert_sizes`). Asking for help or handing work over never carries a size: you say when it's needed, and Tasks
  shows when the person can start it (their work due first). **I'll take it** asks the person how big it is
  (`size_needed` without one) and its due date follows from their workload. Work given to someone unsized asks them in
  the panel ("How big is this?"); sizing it re-checks their queue at once, so their manager hears straight away if a
  date won't be made. The plate shows the person and their managers **how long their work really takes** by size
  (finished work, last 4 months, from starting it to done), so managers can adjust sizes or capacity.
- **A person's plate** (owner, 31 Dec 2026: "allowing people to see the summary of what's on that person's plate is a
  better way to show the workload"; `GET /api/plate?email=`, `src/fit.js plate`): their open work in the order they'll
  do it, each with its due date, when their workload really gets it done (late ones marked) and **why its date
  matters** (goes live, the Marketing Request and who it's for, what waits on it, priority, the project's due date),
  plus who can change those dates (their manager, each project's owners). Work in projects the viewer can't see, and
  their own to-dos, fold into one "own to-dos and private work" line (dates and size only). Shown on Workload ("What's
  on …'s plate"), on Hand-offs, and in the check before work goes to someone (with where the new work would land). The
  "who has room" suggestions are gone (a small team: understanding beats routing).
- **Answers** (`POST /api/asks/:id`): **I'll take it** (due when their workload reaches it), **Pass it on** (to someone
  better placed, with who has room shown: a request from the original asker, or straight to them when the person
  passing manages them), **Say no** (a reason is required), **Withdraw** (the asker). Nobody suggests dates; work given
  by someone above you can't be declined.
- **Reporting lines** (`src/lines.js`): from Marketing Requests' `GET /api/team`, asked as the signed-in person over the
  `REQUESTS` binding (the Who's who source: the people directory with admin-approved managers), refreshed at most
  every 10 minutes from people's own visits and kept in `people_lines` for automations. No line known → a request
  (the safe default). Staging uses the fictional `TEST_LINES` (`src/test-people.js`).
- **Exempt**: Marketing Requests' steps and the Asset Library (an approved request is the go-ahead) and staging's sample
  data. **Automations** act for the project's owner (assign if the owner manages the person, else ask).
- **Hand-offs page** (`/handoffs`, sidebar): Asked of me, I asked, and **My team** for managers (everything asked of
  anyone under them in the last 14 days; they can answer for them: "Yes for Mae", pass it on, say no).
  The task panel shows a task's open requests with the same buttons. Alerts: `task_request` and `at_risk` are asks
  (emailed right away, reminders after 2 and 5 working days, closed when answered);
  `ask_answered`, `invited` are Inbox only.
- **Workflows** (`src/workflows.js`): My board is yours alone. **Ask for help** on a card (`POST /api/tasks/:id/share`)
  turns it into an **open workflow** (privacy `open`, source `board`) that you run (admin, owner): the card moves in,
  the person asked gets a request (or the work, if they're under you) and anyone invited becomes a member. You can
  make the people you invite admins. Workspace members see open workflows (Hand-offs → Open workflows you can join)
  and **join without asking** (`POST /api/projects/:id/join`); the owner can remove people from Members, and a removed
  person can't see or rejoin it unless invited again (`project_removed`).
- **Projects from Marketing Requests** are managed by the **lead of the request type's owning team** (`type_owner` in
  the link payload: admin); the person doing the work runs it day to day as a member. Only people in marketing can be
  made admins of such a project (`marketing_only`).

## Installable app (PWA)

Manifest (Yondr icon, maskable, shortcuts), a service worker that caches **only the app shell** of each build
(network-only for `/api/`, `/files/`, `/__staging`; never stores a redirect or a non-200; the licensed brand fonts
under `/fonts/` stay in the browser's private HTTP cache, not the shell), so warm loads paint at once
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

Storage: table `task_links` (additive), unique index on (`task_id`, `type`, `ref_id`). The task panel's generic
"Linked" list leaves out `asset` links (the Asset Library integration shows them in its own section).

## Integrations (Marketing Requests, Asset Library reviews)

Wired: docs/LINKED-TOOLS.md. An approved request with the marketing task framework's `steps` becomes a project of those steps (assigned, dated, chained; the team lead is told at 3 working days late; LINKED-TOOLS "Steps"); otherwise it becomes a project (workspace and template per request type in
Settings → Integrations; brief read only; file links; people) through the binding-only entrypoint `RequestsLink`,
idempotent per request; Requests shows progress as the viewer and marks the request "ready to deliver" when the
project is complete. Back the other way, a request delivered, cancelled or reopened in Requests tells Tasks
(`/link/requests/<link_id>/state`): delivered completes the Deliver task and shows "Delivered" (other open tasks are
asked about, never closed), cancelled archives the project, reopened restores it. A task can link Asset Library assets (linked items of type `asset`); an Approved review of the
current version moves the task to Done, Changes requested back to Doing (once per result, never over a person's move).
Alert kind `changes_requested` (the assignee; an ask to act under the email rule: emailed right away).
Staging only (README "Staging", the Marketing Requests twin's projects): its end-to-end tests' requests land in the
tests' database, a reseed of its demo reuses the projects of the same titles, and the projects it no longer has are
removed, so the demo keeps one project per demo request.

The Yondr home (overyondrdev.com) reads a summary and search from Tasks as the person, through the binding-only
entrypoint `Hub` (`src/hub.js`, README "Integrations"): what needs them (unread action-needed Inbox items, tasks due
today or overdue), their week, and for owners and admins a portfolio pulse. Read only; it never marks anything read.

## Phase 2

### Team workload (`/workload`)

Each person's load this week and the next three: open tasks due that week (overdue counts in this week), as a bar of
effort points against their weekly capacity, with the task count and "Over by N" / "N free" in words (never colour
alone). **Effort** is an optional task field: S 1 · M 3 · L 5 · XL 8 points, or any whole number; a task without one
counts as 1. Capacity: 10 points a week by default; managers set a default and per-person values. Rows over capacity
open by default to show their tasks; **drag a task** to another person (and/or week) to hand it over; keyboard: Space,
arrows (up/down another person, left/right another week), Space; or the task's **Move to** menu (people with the most
room first, or anyone from the directory). Filters (in the URL): project, vertical, team (the directory's team, as
last picked). **Managers** (workspace owners/admins, app owners/admins) see everyone in the workspace; **members** see
themselves and the people in their projects (member of, created, or have work in). Phones: one week at a time.
Maths: `public/js/workload.js` (shared, tested).

### Content calendar (`/calendar`)

Everything due or going live across every project the person can see (their own list too). Built-in optional task
fields **go-live date** (`publish_date`) and **channel** (email, social, website, blog, print, event, PR, video, paid
ads, other); projects have an optional **vertical** (education, entertainment, commercial: the Asset Library's) and
**region** (Americas, EMEA, APAC, Global). Month, week or list; filters (vertical, region, channel, project) and
colour by project or by channel, all in the URL; a legend names the colours. A task shows on its go-live date
("Live"; in a narrow day cell the badge shrinks to a lichen pip, and the chip never spills out of its cell) and on its due date; **drag a chip** to move that date (keyboard too). The same calendar component as a
project's Calendar view (`drawCalendar` in `public/js/calendar.js`).

### Automations (project menu → Automations)

Ten presets, each a plain-language switch, grouped (When work moves / Who hears what / New tasks / On a schedule).
Settings appear only while a preset is on. Project admins change them; everyone sees them.

| Preset | Default | Does |
| --- | --- | --- |
| `review_assign` | off | moved to Review → the approver (picked with the directory picker) becomes the assignee |
| `subtasks_review` | off | all subtasks done → the parent moves to Review (if it was To do/Doing) |
| `checklist_review` | off | every checklist item ticked → Review (if To do/Doing) |
| `start_doing` | off | the start date comes → To do becomes Doing (once per start date; moving it back sticks) |
| `done_notify` | on | done → tell the person who asked (option: and followers) |
| `unblocked_notify` | on | the last blocker is done → tell the assignee |
| `overdue_alert` | on | overdue → alert the assignee once (option: and the project owner) |
| `section_assignee` | off | new tasks in a section → a set person (when they have no assignee) |
| `assign_creator` | off | new tasks with no assignee → the person who added them |
| `weekly_tasks` | off | every week on a chosen day (owner's time zone) → add listed tasks, due that day, once per date |

Rule changes are made by **Automation** (a system actor with the rights it needs) through the ordinary task code, so
roles, history and alerts behave as usual. The task's history says "… (done automatically by the rule "X")".
**No loops:** every automatic change carries the chain of rules that led to it; a rule never fires when it's already
in the chain, and chains stop after 3 (`canFire`, `public/js/rules.js`). Scheduled rules claim each
(rule, project, task/date) once in `automation_runs`. They run with the background jobs (no extra cron).

### Project status updates and the Portfolio

A project's **Updates** tab: On track / At risk / Off track and a short note, newest first. **Draft from this week**
fills the form with a factual summary of the last 7 days (done, added, in review, overdue, next due, comments; and a
suggested status: off track with 3+ overdue or any late high/urgent task, at risk with any overdue). It is
deterministic (no AI), so it only says what the activity log and the tasks say; the person edits it and posts. The
**Portfolio** (`/portfolio`) lists every project in the workspace the person can see: latest status and note, owner,
progress (done of total), next due date and overdue count, worst first. Project settings add the owner (directory
picker), vertical, region and a **status reminder day**: from 9 am in the owner's time zone that day, if there's no
update in the last 6 days, an Inbox item (`status_due`), once per project and date.

### Slack and Google Calendar (built, off)

Everything is behind owner switches (Settings → For app owners) that only work once the secrets exist; set-up steps
for the IT admin are in [docs/INTEGRATIONS.md](INTEGRATIONS.md), the Slack app manifest in `slack/manifest.json`.
- **Slack** (`SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN`): `/task …` (quick-add rules) and the message shortcut "Create
  task from message" add a task to the person's own list; alerts as Slack DMs instead of email (per person). Every
  request is verified with the signing secret (v0 HMAC, within 5 minutes); the Slack user is matched by their verified
  profile email, which must be an allowed Yondr address of someone with a workspace. `POST /slack/commands`,
  `POST /slack/interactivity` (404 while off).
- **Calendar link** (no admin, no secret; owner switch "Calendar links"): each person makes a private iCal URL
  (`GET /cal/<secret>.ics`: their open tasks' due and go-live dates as all-day events, projects they can still see).
  Only the SHA-256 of the secret is stored; a new link revokes the old; "Turn it off" revokes it. The OAuth /
  service-account push-sync design is in INTEGRATIONS.md (not built).

### AI help (Workers AI, binding `AI`)

Only three things, each a preview the person accepts, marked **AI draft**, never a silent edit:
"Suggest steps from the brief" (checklist or subtasks), "Summarise" a thread of 4+ comments, and "What changed while
I was away?" (My Tasks, or a project; fewer than 6 changes → just the list, no AI; otherwise a summary plus the list
to check it). The prompt tells the model to use only what it's given; the input is only what the person can see.
Costs: a small model (`@cf/meta/llama-3.1-8b-instruct-fast`), answers cached per input hash (free, not counted),
a daily limit per person (default 20; owner setting), and an owner switch to turn it off.

### Custom fields, dependency arrows, bulk edit

- **Custom fields per project** (text, number, date, pick one, pick several, person): project admins add, rename,
  reorder, change choices (a choice in use can't be removed) and archive them (project menu → Custom fields). They are
  List columns (edited in place; phones show them as labelled lines), task-panel fields, and filters under **More**
  (`cf.<id>=` in the URL: a choice, `me`, "has a value" `*`, "empty" `-`, `>=5`, `before:`/`after:` dates). Values
  are checked by the shared rules (`public/js/fields.js`). Templates keep the fields and the tasks' values (dates
  relative).
- **Dependency arrows** on the Timeline: from the end of the task waited for to the start of the waiting task; red and
  dashed when the waiting task starts before the other is due. Bars' labels say "waits for …".
- **Bulk edit** in List (a tick column) and Board (a tick on each card, shown on hover/focus or with **Select**):
  Shift+click selects a range, Ctrl/⌘+click a card adds it; Escape clears. The bar at the bottom sets assignee, due
  date, status, section, and under More: tags (add/remove), priority, a custom field, move to another project, or the
  trash. Each task goes through the ordinary rules; ones that can't change are listed with why. **Undo** (in the
  toast) puts every changed task back exactly as it was (`bulk_ops`, the person who did it, within a day).
- **Moving tasks between projects** (bulk, or `POST /api/tasks/:id/move`): edit rights on both; subtasks come along;
  the assignee must see the new project.

### Not in phase 2

Custom statuses per project, import from Asana/Teamwork CSV, Google Calendar push sync (designed), the Marketing
Requests and Asset Library wiring (the integrations work, on top of "Linked items" above), Ops wiring.
