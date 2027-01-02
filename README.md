# Yondr Tasks

The marketing team's task manager: projects and day-to-day tasks, as a board, a list, a calendar or a timeline; My
Tasks as everyone's home; an Inbox that only tells you what needs you. Planned for **https://tasks.overyondrdev.com**
(staging twin **https://staging-tasks.overyondrdev.com**), behind the shared Yondr Google sign-in. Installable as a
desktop app from Chrome. Product spec: [docs/SPEC.md](docs/SPEC.md).

**Phase 2** (PR #2): team **Workload**, a **Content calendar** across projects, ten **automation** presets per project,
weekly **status updates** and a **Portfolio**, **custom fields**, **bulk edit** with Undo, **dependency arrows** on the
Timeline, **desktop notifications** with the app closed (Web Push), **AI help** (Workers AI), **linked items** for the
other Yondr tools, and **Slack** and **calendar links** (built, off until connected:
[docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)).

**Status (11 Dec 2026): live** at https://tasks.overyondrdev.com (production: features only, no sample data or
staging tools; `/__staging/*` is a 404). The staging twin at https://staging-tasks.overyondrdev.com keeps the fictional
people, the sample workspace and the role tools.

## Map

| Path | What |
| --- | --- |
| `src/index.js` | Routing, sign-in gate on every request, static files, CSP (incl. the feedback widget and people picker), cron |
| `src/http.js` | CSRF rule (`X-Yondr-Tasks: 1` + own Origin; Ops and Marketing Requests on one path each), JSON helpers |
| `src/auth.js`, `src/access.js` | Who is signed in (`DEV_EMAIL` on localhost only); app, workspace and project roles, enforced here |
| `src/tasks.js` | Tasks: create, change, move (fractional ranks), complete, recurring, subtasks, checklist, contributors and followers (a task's people by role), dependencies, My Tasks, filters, search |
| `src/myboard.js`, `src/board-demo.js` | My board: each person's own private board (made once on the first visit, concurrency-safe; its rules: always theirs, Done column = done); the fictional people's demo to-dos (staging only) |
| `src/projects.js`, `src/templates.js` | Workspaces, projects, members, sections, templates, trash |
| `src/comments.js` | Comments, @mentions, reactions, attachments (private R2) |
| `src/inbox.js`, `src/prefs.js` | The Inbox (bundled, no duplicates), per-person alert settings and quiet hours |
| `src/jobs.js`, `src/notify.js`, `src/emailrule.js` | Background jobs (due alerts, emails, reminders, daily summaries), the one `notify()` (Resend) and the email rule (what is emailed, when, limits, one-click unsubscribe) |
| `src/ops.js`, `src/integrations.js` | Ops health check and roles; the phase 1 person-path seam `POST /api/integrations/requests` |
| `src/integrations/`, `public/js/integrations.js` | Marketing Requests → projects (binding-only entrypoint `RequestsLink`), Asset Library reviews on tasks, Settings → Integrations (docs/LINKED-TOOLS.md) |
| `src/links.js` | Linked items from other Yondr tools on a task (docs/SPEC.md "Linked items": the integrations' contract) |
| `src/fields.js`, `src/bulk.js` | Custom fields per project; bulk edit and its Undo; (moving tasks between projects is in `src/tasks.js`) |
| `src/automations.js` | The ten automation presets: event rules, alert switches, scheduled rules; the no-loop chain guard |
| `src/status.js`, `src/planning.js` | Status updates, the week's draft, Portfolio, reminders; Workload and the Content calendar |
| `src/push.js`, `src/webpush.js` | Desktop notifications: subscriptions, bundling; RFC 8291 encryption and VAPID with WebCrypto |
| `src/ai.js`, `src/appsettings.js` | AI help (cache, daily limit, owner switch); owner settings and `features` |
| `src/slack.js`, `src/ical.js`, `slack/manifest.json` | Slack (signed requests, `/task`, shortcut, DMs) and private calendar links; both off until connected |
| `src/firstrun.js` | Production first run: the first app owner to open the app creates the `FIRST_RUN_WORKSPACE` workspace ("Marketing") and points Marketing Requests at it (Campaign launch for every type); once, never on staging |
| `src/schema.js` | D1 schema with the stored-version gate (`SCHEMA_VERSION`): a cold start reads one row; additive only |
| `src/staging.js`, `src/staging-roles.js`, `src/sample.js`, `src/test-people.js` | The staging twin: test sign-in, reset, sample workspace, Outbox, ribbon, the owner's role bar and walkthrough (`/__staging/flows`); fictional people |
| `src/yondr-session.js` | **Unchanged copy** of `overyondr-website-v1/auth/src/session.js` (CI compares) |
| `public/app.js`, `public/js/*.js` | The app (plain ES modules, no framework): `core` (escaping `html`, API, toasts, dialogs), `dnd` (drag and drop + keyboard), `project`, `board`, `listview`, `calendar`, `timeline`, `detail` (task panel), `mytasks`, `inbox`, `workspace`, `palette` (Q and Ctrl/Cmd+K), `settings` (settings, help, filters), `tour`, `pwa` |
| `public/js/rank.js`, `dates.js`, `recur.js`, `text.js` | Pure rules shared by the Worker and the page: ranks, natural dates, recurrence, rich text and mentions |
| `public/js/fields.js`, `workload.js`, `rules.js` | Shared too: custom-field values and filters, effort, channels, verticals, regions; workload maths; automation presets and `canFire` |
| `public/js/workloadview.js`, `contentcal.js`, `updates.js`, `bulkbar.js`, `rulesui.js`, `fieldsui.js` | Workload, Content calendar, Updates and Portfolio, the bulk-edit bar, the Automations and Custom fields dialogs |
| `public/sw.js`, `public/manifest.webmanifest`, `public/icons/` | Installable app: shell-only service worker, manifest, Yondr icons |
| `scripts/` | `build-static.mjs` (bundles `public/`), `check.mjs`, `check-staging.mjs`, `secret-scan.mjs`, `make-staging-key.mjs` |
| `test/`, `e2e/` | `node --test` (API rules, roles, ranks, recurrence, bundling, emails); Playwright end to end + layout check |

## How it works

- **Sign-in on everything** except `/robots.txt`, `/brand/*`, `/icons/*`, `/manifest.webmanifest`, `/sw.js` (no
  data; browsers fetch them without the session), the token-only `GET /api/ops/health`, Slack's signed
  `POST /slack/commands|interactivity` and `GET /cal/<secret>.ics` (both 404 until switched on). Pages → 302 to the Yondr
  sign-in, API → 401. No Cloudflare Access. `workers_dev` and `preview_urls` are false.
- **Hand-offs** (docs/SPEC.md "Hand-offs"; owner, 31 Dec 2026: "hand off the baton and ask for help when needed"): work
  and dates only for people under you in your reporting line (`src/asks.js`; lines from Marketing Requests' `/api/team`,
  `src/lines.js`); anyone else is asked for help and says yes, passes it on or says no. Dates come from workload, never
  from people (`src/fit.js`: when each person can really finish; a daily check flags work that will miss its date to
  the person's manager). **The expert sizes the work**: only the person doing a task (or their manager adjusting it)
  says how big it is; nobody asking for help guesses it. **Learned from history** (`src/learn.js`): sizes come from
  similar and repeat finished work at the person's pace, capacity from what they really finish in a week; people are
  asked only when there's no history, and a size they set wins. **What's on someone's plate** (Workload, Hand-offs, the ask/assign check): their work in order,
  when each will really be done and why the date matters. `/handoffs` lists what's asked of you, what you asked and (managers) what's asked of your team. **Ask for
  help** on a My board card turns it into an open workflow you run; anyone can join, you can remove (`src/workflows.js`).
- **Roles** (docs/SPEC.md "Roles"): app owner/admin; workspace owner/admin/member/guest; project admin/member/viewer;
  private projects; **My board**, each person's own private board (only its owner can open it: not admins, not app
  owners). Can't see it = 404.
- **My board** (docs/SPEC.md "My board"): `/board` in the sidebar under My Tasks. Made on the first visit (`GET /api/me`
  or `GET /api/board`), once even when two visits race (`personal_boards`, claimed with `INSERT OR IGNORE`). An earlier
  personal list (My Tasks quick add) becomes the board. Columns To do / Doing / Done, renamed, added and reordered by
  its owner; a card in Done is done. Always its owner's (no assignee, comments, collaborators or dependencies, enforced
  in the Worker). Listed in My Tasks with a "My board" tag (setting `board_in_my_tasks`, on by default), in its owner's
  Workload row and Content calendar only. A card can move into a project; project tasks never move onto a board. Not a
  project: not in project lists, the Portfolio, templates, automations, custom fields or the Requests link.
- **My work** (owner, 21 Dec 2026; docs/SPEC.md "My work"): **My tasks opens the board** (Asana-style), unless the person
  chose List on its List / My board switch (remembered in the browser). The board also holds **every project task
  assigned to its owner** (open, plus done in the last 7 days), each card naming its project with a link that opens the
  project. Where such a card sits is the owner's own view (`board_places`, SCHEMA_VERSION 8; `PUT /api/board/place`):
  the task stays in its project's section; into Done completes it in its project, out of Done reopens it. On My work a
  task opens as a **dialog** over the board, not the side panel. **New task** (Q, the sidebar, Add task, a column's
  "+ Add task") is a dialog with every field: name, notes, where (My board, just me, by default, or a project), column
  or section, assignee (projects), start and due dates, priority and tags.
- **Alerts and email** (docs/SPEC.md "Alerts"): the Inbox is the single place. Email follows the platform's email rule
  (handbook 06 "Emails to people"; `src/emailrule.js`) and each person's **Email settings** (in place on **Your profile**,
  `/profile#email`, which their picture at the foot of the sidebar opens; owner, 20 Dec 2026; the old `/settings` and
  `/settings#email` open it too; linked from every email; handbook 06 "Email settings: each person chooses"):
  **Asked to act** (review a task given to you in Review, changes requested): right away (default) or twice a day
  (9:00 and 14:00 Eastern, working days, together in one email); never off; at most two reminders (2 and 5 working
  days). **Mentioned**: right away (10 minutes later if unread, three or more as one email, max 10 a day; default),
  hourly, daily or weekly roundup, or off. **Everything else**: off (default), daily or weekly roundup. Roundups: daily
  at an hour 8 am–6 pm Eastern (default 9, working days only unless unticked), weekly on a day and hour (default
  Monday 9); one email with everything since the last; never empty. Right-away mentions: one email per task per person
  per hour (asks are never held back; a waiting mention rides along with the ask); never about your own action.
  `List-Unsubscribe` one click for optional kinds via the signed `/email/unsubscribe` (no session; sets that kind to
  Off; its key is made once in the `settings` table, no secret). Earlier settings carry over (mentions off → Off;
  daily digest at H → everything else daily at H). Browser notifications opt-in.
- **Background jobs** (one cron, production; API requests as a backstop on staging): due alerts, emails/Slack DMs,
  digests, scheduled automations, status reminders, desktop notifications.
- **Presence-lite:** polling every 15–20 s for "Updated by X just now". No WebSockets, no Durable Objects.
- **Data:** additive schema; nothing hard-deleted (trash and archive with restore); attachments private in R2, served
  only to people who can see the task, never as script (sandboxing CSP; SVG and HTML download).
- **People fields** use the shared directory picker (`data-people`, overyondr-website-v1 docs/PLATFORM.md §8).
  @mentions suggest only the project's people.
- **Feedback widget** on every page (`data-project="tasks"`; the staging twin loads the feedback tool's twin).
- **UI kit** (owner, 12 Dec 2026; overyondr-website-v1 handbook 13 "UI kit"): `public/yondr-ui.css`,
  `public/yondr-shell.js` and `public/yondr-avatar.js`, with the portal icon map `public/yondr-icons.js` and `.css`, are
  unchanged copies of overyondr-website-v1 `scripts/shared/` (CI compares them; `npm run check` lets only the first
  three use `innerHTML`). The sidebar header and the phone bar show the Tasks tile (handbook 13 "Portal icons"); a rail
  taller than the screen gets the kit's `.y-sb-scroll` (`fitNav()`). The sidebar is the kit's: `drawShell()` in
  `public/app.js` renders it with the escaping template (Search `Ctrl K`, New task, My tasks, My board, Inbox, Workload,
  Calendar, Portfolio, Projects with their colour squares, New project, the workspace, saved filters; Tour, Help, your
  picture (opens **Your profile**, `/profile`: who you are, Email settings, then the rest of your settings and Sign out), Collapse `[`), and `YondrShell.wire()` adds the 64 px rail (remembered per person; collapsed
  by default below 1024 px), the phone drawer (720 px and below) and the `[` shortcut. Every person (assignees,
  collaborators, comments, activity, workload, members, presence lines, Inbox) is `avatar()` in `public/js/core.js`, a
  wrapper over `YondrAvatar.html`: the Google photo from auth.overyondrdev.com (CSP `img-src
  https://lh3.googleusercontent.com`, `connect-src https://auth.overyondrdev.com`), else first and last initials;
  staging's test sign-in always shows initials. Light only for now (`<html data-theme="light">`): `app.css` maps the
  app's components onto the kit's tokens but has no dark mode yet.
- **Brand type** (owner, 11 Dec 2026; overyondr-website-v1 handbook 13 "Brand type"): Exposure and Milling from 205TF.
  Page titles Exposure [-20]; everything else Milling Triplex 1mm regular (soft type, UI kit), with 1.5mm only for
  tiny counts and initials. `public/yondr-type.css` and
  `src/yondr-fonts.js` are unchanged copies of overyondr-website-v1 `scripts/shared/` (CI compares them). The font files
  are never in this repository (`npm run check` fails on any 205TF file): the Worker serves `/fonts/*` from the private
  R2 bucket `yondr-v1-licensed-fonts` (binding `YONDR_FONTS`, read only, production and staging), same-origin, only
  after the sign-in. The service worker keeps `yondr-type.css` and the UI kit files in the shell but leaves the fonts to the browser's private
  HTTP cache. Emails keep their system fonts. Locally, put the woff2 files into the local bucket (`npx wrangler r2 object
  put yondr-v1-licensed-fonts/fonts/<name> --local --env staging --file …`), or you see the metric-matched fallbacks.

## Integrations

docs/LINKED-TOOLS.md has the details (docs/INTEGRATIONS.md is the IT admin guide for Slack and Google Calendar). In short:
- **Marketing Requests → Tasks**: an approved request becomes a project in the workspace and template chosen in
  Settings → Integrations (app owners and admins), with its brief (read only, top of the project), file links, due
  date and people. Requests calls the named entrypoint `RequestsLink` over its `TASKS` binding (reachable only through
  a service binding; no token), idempotent per request (`link_id`). The request page shows the project's progress, read
  here as the viewer; a complete project marks the request "ready to deliver" for its assignee to confirm. A request
  delivered, cancelled or reopened in Requests tells Tasks: Deliver done and "Delivered" (open tasks asked about, never
  closed), the project archived, or restored.
- **Asset Library reviews on tasks**: link an asset (paste or pick); the task shows its thumbnail, version, review state
  and comment count (read as the person over the `ASSETS` binding). Approved (current version) → Done; Changes
  requested → Doing and the assignee is told. Once per result, never over a person's own move, never in a loop.
- Bindings: `ASSETS` (`yondr-asset-library`), `REQUESTS` (`yondr-marketing-requests`, for its request types);
  staging binds their twins and accepts their fictional people's test sessions (staging only).
- API: `GET|PUT integrations/settings` · `GET integrations/requests/:link_id/progress` ·
  `GET integrations/projects/:id/request` · `GET integrations/assets?q=` · `GET integrations/assets/:id/thumb` ·
  `GET|POST tasks/:id/assets`. Entry point (binding only): `POST /link/requests`, `GET /link/requests/:link_id/status`,
  `POST /link/requests/:link_id/state`.
- **The Yondr home (hub API)** (`src/hub.js`; overyondr-website-v1 handbook 02 "Hub API"): the Dev Portal's home on
  overyondrdev.com reads `GET /api/hub/summary[?tz=]` (unread "needs you" Inbox items, then the person's own tasks due
  today or overdue; the next 7 days of their tasks; owners and admins get a portfolio pulse) and `GET /api/hub/search?q=`
  (the app's own search: projects and tasks, at most 8). Only through the named entrypoint `Hub`, over a service binding
  with `entrypoint: "Hub"`, as the person (their `yondr_session` only); the public host answers 404 on `/api/hub/*`.
  Read only: nothing is marked read.

## Develop and test

```
npm ci
npm run check      # bundle public/, syntax, Wrangler safety, additive SQL, CSP-clean front end, no personal emails/secrets, staging guard
npm test           # node --test: API through the real Worker over node:sqlite
npm run dev        # the staging twin on http://localhost:8787 with a local database (needs .dev.vars, below)
npm run e2e        # Playwright against the local twin (starts it if needed); E2E_CHROME=/path/to/chrome to use an installed Chrome
```

`.dev.vars` (git-ignored): `DEV_EMAIL="olive.owner@overyondr.com"` signs you in on localhost; a `dev_as` cookie or an
`X-Dev-Email` header acts as another fictional person. `POST /__staging/reset` (no key needed on localhost) loads the
sample workspace: Olive Owner, Ari Admin, Mo Member, Mae Maker, Gil Guest and the role bar's Lee Lead, Dana Designer,
Casey Copy, Sam Requester and Mira Manager; seven projects.

## Staging

Same code as production plus `src/staging.js` and `src/staging-roles.js`, all behind `STAGING = "1"` (only in
`env.staging`; `npm run check:staging` fails otherwise; every `/__staging/*` path is a plain 404 in production, tested in
`test/staging-roles.test.js` and `e2e/rolebar.spec.mjs`). Own D1 `yondr-tasks-staging` and R2 `yondr-tasks-staging`
(created 10 Dec 2026), no cron, email to the Outbox (`/__staging/outbox`), the red ribbon. Test sign-in for fictional
people with a staging-only key pair; CI keys stored hash-only; owners get "Try it as someone else" at `/__staging/`.
`E2E_TARGET=staging STAGING_TEST_SESSION_KEY=… npm run e2e:staging` runs the suite against staging.

**Two databases: the demo and the tests'.** `DB` (`yondr-tasks-staging`) is the **demo** the owner and the team review;
only an owner's **Reset the demo** resets it. `DB_E2E` (`yondr-tasks-staging-e2e`, created 11 Dec 2026) belongs to the
end-to-end tests: every request with a CI key (`X-Staging-Key`), or a test session or owner stand-in minted with one
(signed claim `scope: "e2e"`), runs against it (`scopedEnv` in `src/staging.js`), with its attachments under `e2e/` in
the bucket. So `POST /__staging/reset` and every e2e run reset only the tests' own data, never the demo someone is
looking at. The cross-tool test (`e2e/integrations.spec.mjs`) has to use the demo, because the other twins reach this
one over service bindings: it is opt-in (`E2E_DEMO=1`, header `X-Staging-Scope: demo`) and never resets anything.
The same pattern fits the other twins: a second D1 bound only in `env.staging`, chosen per request by the CI key, and a
reset that only ever touches that database.

**The Marketing Requests twin's projects** (staging only; production ignores all of it, `test/staging-requests.test.js`).
That twin has one database for its demo and its tests, and calls in over its binding (`RequestsLink`), so:
- while its database holds its end-to-end tests' data it sends `X-Staging-Scope: e2e`, and those projects go to
  `DB_E2E` (`requestsLinkEnv`; honoured only on the binding, never from the internet);
- each reseed of its demo makes the same demo requests again with new link ids: a new link id whose title already has a
  request project here takes that project over (`reuseDemoProject`; the sample's own booth kit is preferred), so a
  reseed never adds projects;
- after a reseed it sends the link ids it still has (`POST /link/staging/requests-demo { keep }`, binding only), and the
  request projects it no longer has are removed with everything under them (`tidyRequestProjects`);
- **Tidy Marketing Requests projects** on `/__staging/flows` (owners) keeps the newest project of each title and drops
  the tests' ("E2E …"); `POST /__staging/requests-tidy` does the same with a CI key (`X-Staging-Scope: demo` for the
  demo; optional `{ keep: [link_id] }`). Our own projects and the sample are never touched.
- every end-to-end reset of that twin (its database empty) sends `{ keep: [] }` in the e2e scope, so the tests'
  database here never piles up its "E2E …" projects either.

**A browser signed in with a CI key sees the tests' database**, not the demo: "Open in Tasks" from the Requests demo
then reads "This isn't here any more". Review the demo signed in with your own account (and the role bar).

**Staging pages**: the feedback widget comes from the feedback tool's staging twin (`staging-feedback.overyondrdev.com`),
so nothing from staging reaches live feedback; HTML is sent with `Cache-Control: … no-transform`, so Cloudflare doesn't
add the zone's Web Analytics beacon, which the CSP would block (console noise).

**Role bar and walkthrough** (like the Marketing Requests twin). Owners signed in with their own account (the staging
`OWNER_EMAILS` secret) get a bar at the top of every page: **Marketing lead** (Lee Lead, workspace owner), **Designer**
(Dana Designer, member), **Copywriter** (Casey Copy, member), **Requester** (Sam Requester, follows the project made from
his request as a viewer) and **Manager** (Mira Manager, workspace admin: Portfolio, Workload, capacity). A click switches
the whole app to that fictional person for 2 hours (the same test session as "Try it as someone else"); **Back to me**
returns. Lee, Dana, Casey and Sam are the same fictional people as in the Marketing Requests twin, so a request
submitted and approved there lands here with the same people. `/__staging/flows` is the walkthrough: numbered steps per
role that switch the role and open the right screen, the cross-tool flow with the Requests and Asset Library twins, and
**Reset the demo** (empties the demo and loads the sample again). On phones the bar is one **View as** menu. The bar's script is `/__staging/rolebar.js`, never in
`public/` (`npm run check`). The e2e tests stand in for an owner with the CI key (`POST /__staging/test-login
{ as_owner: true }`); locally DEV_EMAIL is the owner and the bar switches `dev_as`.

**Sample workspace** (`src/sample.js`): seven projects in different states (a campaign At risk, a launch Off track, a
content calendar On track, an event, a private project, a project made from a Marketing Requests request with its brief,
and an archived one), every fictional person's **My board** with a few of their own to-dos (`src/board-demo.js`; also
seeded the first time a fictional person opens their board on a demo that was never reset), automations on, custom fields, timeline dependencies, Dana over capacity in Workload, go-live dates
and channels on the Content calendar, comments with @mentions in people's Inboxes, the Asset Library twin's draft
(`smpflyerdraft`, In review) linked to a design task, and Settings → Integrations pointing Requests at the workspace. The
library reads linked assets as the person, and it knows real people, not this twin's fictional ones: the asset's live
review state shows when an owner views it as themselves.

## Launch ("ship it")

Done on 10 Dec 2026: staging deployed on `staging-tasks.overyondrdev.com`; staging test key made with
`node scripts/make-staging-key.mjs`; staging secrets `STAGING_TEST_PRIVATE_JWK` and `OWNER_EMAILS`; production D1 and
R2 created; `OPS_HEALTH_TOKEN` set on `yondr-tasks` (paired with `TASKS_OPS_HEALTH_TOKEN` on `yondr-ops`).

Done on 11 Dec 2026 ("put tasks live"): production `OWNER_EMAILS` and a new production VAPID pair set; PRs #1–#3
merged; `npm run deploy` attached `tasks.overyondrdev.com`. The first owner to open the app gets the "Marketing"
workspace and the Settings → Integrations defaults (`src/firstrun.js`). The steps, for the record:
1. Set production `OWNER_EMAILS` (and `RESEND_API_KEY` when email should start).
2. Merge this repository's PR, then `npm run deploy` (attaches `tasks.overyondrdev.com`). Check signed out → sign-in,
   signed in → My Tasks.
3. List `tasks.` (and `staging-tasks.` if not yet) in the Access Bypass app "Yondr sites (Google sign-in)" (Bypass only).
4. Yondr Ops: `LAUNCHED.tasks = true` (and `'tasks-staging'`) in `src/checks.js`, deploy Ops.
5. Dev Portal: move Yondr Tasks from `comingSoon` into `portals` (overyondr-website-v1 `src/pages/portal.astro`).
6. Owner: `/__staging/` → Create a CI key → GitHub secret `STAGING_TEST_SESSION_KEY`.
7. Phase 2: production VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`; a new pair, not staging's: generate with
   WebCrypto as in the PR and pipe straight into `npx wrangler secret put`). Workers AI needs nothing (the `AI`
   binding is in `wrangler.jsonc`). Slack and calendar links stay off until the IT admin follows
   [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) and an owner switches them on.

## Secrets

| Name | Where | What |
| --- | --- | --- |
| `OWNER_EMAILS` | production (at launch), staging (set) | comma-separated app owners |
| `OPS_HEALTH_TOKEN` | production (set) | Yondr Ops' deep check (`GET /api/ops/health`); pair: `TASKS_OPS_HEALTH_TOKEN` on `yondr-ops` |
| `RESEND_API_KEY` | production only | sending access, domain `overyondrdev.com`; from `tasks@overyondrdev.com` |
| `STAGING_TEST_PRIVATE_JWK` | staging only (set) | signs test sessions (`scripts/make-staging-key.mjs`) |
| `STAGING_TEST_SESSION_KEY` | GitHub Actions | a staging CI key (owner creates it at `/__staging/`) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | staging (set 10 Dec 2026), production at launch | desktop notifications (Web Push): the P-256 key pair, base64url (65-byte public point, 32-byte private scalar); off without them |
| `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN` | when Slack is connected (docs/INTEGRATIONS.md) | Slack request signing; the bot token for replies and DMs |

## API (all JSON under `/api/`, signed in; changes need `X-Yondr-Tasks: 1` and the site's Origin)

`GET me` · `GET|PUT prefs` · `GET|POST workspaces` · `GET|PATCH workspaces/:id` · `PUT workspaces/:id/members` ·
`GET workspaces/:id/trash` · `GET templates?workspace=` · `POST projects` · `GET|PATCH projects/:id` ·
`POST projects/:id/(archive|unarchive|trash|restore|template)` · `PUT projects/:id/members` ·
`GET projects/:id/changes?since=` · `POST projects/:id/sections` · `PATCH sections/:id` · `POST tasks` ·
`GET tasks?assignee=&due=&priority=&tag=&status=&done=&text=` · `GET|PATCH tasks/:id` · `POST tasks/:id/(complete|trash|restore|followers|deps|checklist|comments|attachments)` ·
`PATCH checklist/:id` · `PATCH comments/:id` · `POST comments/:id/reactions` · `POST attachments/:id/trash` ·
`GET my-tasks` · `GET board` (My board, made on the first visit, with the project tasks assigned to me) · `PUT board/place` (where one of those sits on my board) · `GET search?q=` · `GET inbox?filter=` · `GET inbox/count` · `POST inbox/read` ·
`POST inbox/:id/unread` · `POST inbox/archive` · `GET|POST filters` · `POST filters/:id/archive` ·
`POST integrations/requests` · `GET ops/health` (token) · `GET|PUT ops/roles` (app owners, from Ops).

Phase 2: `POST tasks/bulk` · `POST bulk/:id/undo` · `POST tasks/:id/move` · `POST tasks/:id/links` · `PATCH links/:id` ·
`POST links/:id/remove` · `POST projects/:id/fields` · `PATCH fields/:id` · `GET projects/:id/automations` ·
`PUT projects/:id/automations/:preset` · `GET|POST projects/:id/updates` · `POST projects/:id/updates/draft` ·
`PATCH updates/:id` · `GET portfolio?workspace=` · `GET workload?workspace=&project=&vertical=&team=` ·
`PUT workload/capacity` · `GET calendar?workspace=&from=&to=` · `GET push` · `POST push/(subscribe|unsubscribe|test)` ·
`GET|POST calendar-feed` · `POST calendar-feed/revoke` · `POST ai/(checklist|thread|catch-up)` · `GET|PUT app-settings` ·
`POST people/seen`. Task fields added: `effort`, `publish_date`, `channel`, `fields` ({ field id: value }), `links`
(count; the list on `GET tasks/:id`). `POST tasks/:id/checklist` also takes `{ items: [...] }`.

## Tour

The Tasks tutorial (owner, 13 Dec 2026; handbook 13 "Tours"): the UI kit's `public/yondr-tour.js` and `yondr-tour.css` (unchanged copies, CI compares), replacing the seven-step `public/js/tour.js`. Shown **once, on a person's first visit**, tracked by login in D1 (`tour_progress`, SCHEMA_VERSION 6; `GET`/`POST /api/tour`, `src/tour.js`); Skip and Escape count as seen; **Tour** in the sidebar, Settings and Help replay it. Step 4 opens My tasks; the tour returns to where it started. Project boards and timelines set `data-sidebar="rail"`: the kit's sidebar stays the rail there, even when pinned (My board, where My tasks opens, keeps the person's choice).

| # | Who | Title | Text |
| --- | --- | --- | --- |
| 1 | everyone | Your day starts here | My tasks shows everything assigned to you, in every project. |
| 2 | everyone | Your own board | Your private to-dos in To do, Doing and Done. Only you see it. |
| 3 | everyone | Drag to move work | Open a project as a board and drag cards between columns. On a phone, press and hold. |
| 4 | everyone | Everything about a task | Click a task to open its panel: dates, files, comments and subtasks. |
| 5 | everyone | Only what needs you | The Inbox collects mentions, replies and due dates. Workload shows who has room. |

A new feature: a step with `since: TOUR_VERSION + 1` and a bumped `TOUR_VERSION` (people who saw the tour get a mini
tour of only the new steps, once); `major: false` keeps it out of the full tour (put its text in Help). Staging resets
empty `tour_progress`, so test people start fresh; the tour's end-to-end spec covers the first visit, Skip, replay, the
mini tour after a version bump, a role step and the phone bottom card; other specs switch it off
(`localStorage['yondr-tour.off'] = '1'`).
