# Yondr Tasks

The marketing team's task manager: projects and day-to-day tasks, as a board, a list, a calendar or a timeline; My
Tasks as everyone's home; an Inbox that only tells you what needs you. Planned for **https://tasks.overyondrdev.com**
(staging twin **https://staging-tasks.overyondrdev.com**), behind the shared Yondr Google sign-in. Installable as a
desktop app from Chrome. Product spec: [docs/SPEC.md](docs/SPEC.md).

**Status (10 Dec 2026):** the staging twin is live at https://staging-tasks.overyondrdev.com. Production resources
exist (D1 `yondr-tasks`, R2 `yondr-tasks`, the `yondr-tasks` Worker holding only its secrets) but nothing is deployed
there until the owner says "ship it"; the `tasks.` custom domain attaches on that first `npm run deploy`.

## Map

| Path | What |
| --- | --- |
| `src/index.js` | Routing, sign-in gate on every request, static files, CSP (incl. the feedback widget and people picker), cron |
| `src/http.js` | CSRF rule (`X-Yondr-Tasks: 1` + own Origin; Ops and Marketing Requests on one path each), JSON helpers |
| `src/auth.js`, `src/access.js` | Who is signed in (`DEV_EMAIL` on localhost only); app, workspace and project roles, enforced here |
| `src/tasks.js` | Tasks: create, change, move (fractional ranks), complete, recurring, subtasks, checklist, followers, dependencies, My Tasks, filters, search |
| `src/projects.js`, `src/templates.js` | Workspaces, projects, members, sections, templates, trash |
| `src/comments.js` | Comments, @mentions, reactions, attachments (private R2) |
| `src/inbox.js`, `src/prefs.js` | The Inbox (bundled, no duplicates), per-person alert settings and quiet hours |
| `src/jobs.js`, `src/notify.js` | Background jobs (due alerts, delayed emails, digests) and the one `notify()` (Resend) |
| `src/ops.js`, `src/integrations.js` | Ops health check and roles; the phase 1 person-path seam `POST /api/integrations/requests` |
| `src/integrations/`, `public/js/integrations.js` | Marketing Requests → projects (binding-only entrypoint `RequestsLink`), Asset Library reviews on tasks, Settings → Integrations (docs/INTEGRATIONS.md) |
| `src/schema.js` | D1 schema with the stored-version gate (`SCHEMA_VERSION`): a cold start reads one row; additive only |
| `src/staging.js`, `src/sample.js`, `src/test-people.js` | The staging twin: test sign-in, reset, sample workspace, Outbox, ribbon; fictional people |
| `src/yondr-session.js` | **Unchanged copy** of `overyondr-website-v1/auth/src/session.js` (CI compares) |
| `public/app.js`, `public/js/*.js` | The app (plain ES modules, no framework): `core` (escaping `html`, API, toasts, dialogs), `dnd` (drag and drop + keyboard), `project`, `board`, `listview`, `calendar`, `timeline`, `detail` (task panel), `mytasks`, `inbox`, `workspace`, `palette` (Q and Ctrl/Cmd+K), `settings` (settings, help, filters), `tour`, `pwa` |
| `public/js/rank.js`, `dates.js`, `recur.js`, `text.js` | Pure rules shared by the Worker and the page: ranks, natural dates, recurrence, rich text and mentions |
| `public/sw.js`, `public/manifest.webmanifest`, `public/icons/` | Installable app: shell-only service worker, manifest, Yondr icons |
| `scripts/` | `build-static.mjs` (bundles `public/`), `check.mjs`, `check-staging.mjs`, `secret-scan.mjs`, `make-staging-key.mjs` |
| `test/`, `e2e/` | `node --test` (API rules, roles, ranks, recurrence, bundling, emails); Playwright end to end + layout check |

## How it works

- **Sign-in on everything** except `/robots.txt`, `/brand/*`, `/icons/*`, `/manifest.webmanifest`, `/sw.js` (no
  data; browsers fetch them without the session) and the token-only `GET /api/ops/health`. Pages → 302 to the Yondr
  sign-in, API → 401. No Cloudflare Access. `workers_dev` and `preview_urls` are false.
- **Roles** (docs/SPEC.md "Roles"): app owner/admin; workspace owner/admin/member/guest; project admin/member/viewer;
  private projects; a personal list per person. Can't see it = 404.
- **Alerts** (docs/SPEC.md "Alerts"): the Inbox is the single place; email only for "action needed" items still unread
  after 10 minutes and outside quiet hours; optional daily digest; browser notifications opt-in.
- **Presence-lite:** polling every 15–20 s for "Updated by X just now". No WebSockets, no Durable Objects.
- **Data:** additive schema; nothing hard-deleted (trash and archive with restore); attachments private in R2, served
  only to people who can see the task, never as script (sandboxing CSP; SVG and HTML download).
- **People fields** use the shared directory picker (`data-people`, overyondr-website-v1 docs/PLATFORM.md §8).
  @mentions suggest only the project's people.
- **Feedback widget** on every page (`data-project="tasks"`; the staging twin loads the feedback tool's twin).

## Integrations

docs/INTEGRATIONS.md has the details. In short:
- **Marketing Requests → Tasks**: an approved request becomes a project in the workspace and template chosen in
  Settings → Integrations (app owners and admins), with its brief (read only, top of the project), file links, due
  date and people. Requests calls the named entrypoint `RequestsLink` over its `TASKS` binding (reachable only through
  a service binding; no token), idempotent per request (`link_id`). The request page shows the project's progress, read
  here as the viewer; a complete project marks the request "ready to deliver" for its assignee to confirm.
- **Asset Library reviews on tasks**: link an asset (paste or pick); the task shows its thumbnail, version, review state
  and comment count (read as the person over the `ASSETS` binding). Approved (current version) → Done; Changes
  requested → Doing and the assignee is told. Once per result, never over a person's own move, never in a loop.
- Bindings: `ASSETS` (`yondr-asset-library`), `REQUESTS` (`yondr-marketing-requests`, for its request types);
  staging binds their twins and accepts their fictional people's test sessions (staging only).
- API: `GET|PUT integrations/settings` · `GET integrations/requests/:link_id/progress` ·
  `GET integrations/projects/:id/request` · `GET integrations/assets?q=` · `GET integrations/assets/:id/thumb` ·
  `GET|POST tasks/:id/assets`. Entry point (binding only): `POST /link/requests`, `GET /link/requests/:link_id/status`.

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
sample workspace: Olive Owner, Ari Admin, Mo Member, Mae Maker, Gil Guest; four projects.

## Staging

Same code as production plus `src/staging.js`, all behind `STAGING = "1"` (only in `env.staging`; `npm run
check:staging` fails otherwise). Own D1 `yondr-tasks-staging` and R2 `yondr-tasks-staging` (created 10 Dec 2026), no
cron, email to the Outbox (`/__staging/outbox`), the red ribbon. Test sign-in for fictional people with a staging-only
key pair; CI keys stored hash-only; owners get "Try it as someone else" at `/__staging/`.
`E2E_TARGET=staging STAGING_TEST_SESSION_KEY=… npm run e2e:staging` runs the suite against staging.

## Launch ("ship it")

Done on 10 Dec 2026: staging deployed on `staging-tasks.overyondrdev.com`; staging test key made with
`node scripts/make-staging-key.mjs`; staging secrets `STAGING_TEST_PRIVATE_JWK` and `OWNER_EMAILS`; production D1 and
R2 created; `OPS_HEALTH_TOKEN` set on `yondr-tasks` (paired with `TASKS_OPS_HEALTH_TOKEN` on `yondr-ops`).

At "ship it":
1. Set production `OWNER_EMAILS` (and `RESEND_API_KEY` when email should start).
2. Merge this repository's PR, then `npm run deploy` (attaches `tasks.overyondrdev.com`). Check signed out → sign-in,
   signed in → My Tasks.
3. List `tasks.` (and `staging-tasks.` if not yet) in the Access Bypass app "Yondr sites (Google sign-in)" (Bypass only).
4. Yondr Ops: `LAUNCHED.tasks = true` (and `'tasks-staging'`) in `src/checks.js`, deploy Ops.
5. Dev Portal: move Yondr Tasks from `comingSoon` into `portals` (overyondr-website-v1 `src/pages/portal.astro`).
6. Owner: `/__staging/` → Create a CI key → GitHub secret `STAGING_TEST_SESSION_KEY`.

## Secrets

| Name | Where | What |
| --- | --- | --- |
| `OWNER_EMAILS` | production (at launch), staging (set) | comma-separated app owners |
| `OPS_HEALTH_TOKEN` | production (set) | Yondr Ops' deep check (`GET /api/ops/health`); pair: `TASKS_OPS_HEALTH_TOKEN` on `yondr-ops` |
| `RESEND_API_KEY` | production only | sending access, domain `overyondrdev.com`; from `tasks@overyondrdev.com` |
| `STAGING_TEST_PRIVATE_JWK` | staging only (set) | signs test sessions (`scripts/make-staging-key.mjs`) |
| `STAGING_TEST_SESSION_KEY` | GitHub Actions | a staging CI key (owner creates it at `/__staging/`) |

## API (all JSON under `/api/`, signed in; changes need `X-Yondr-Tasks: 1` and the site's Origin)

`GET me` · `GET|PUT prefs` · `GET|POST workspaces` · `GET|PATCH workspaces/:id` · `PUT workspaces/:id/members` ·
`GET workspaces/:id/trash` · `GET templates?workspace=` · `POST projects` · `GET|PATCH projects/:id` ·
`POST projects/:id/(archive|unarchive|trash|restore|template)` · `PUT projects/:id/members` ·
`GET projects/:id/changes?since=` · `POST projects/:id/sections` · `PATCH sections/:id` · `POST tasks` ·
`GET tasks?assignee=&due=&priority=&tag=&status=&done=&text=` · `GET|PATCH tasks/:id` · `POST tasks/:id/(complete|trash|restore|followers|deps|checklist|comments|attachments)` ·
`PATCH checklist/:id` · `PATCH comments/:id` · `POST comments/:id/reactions` · `POST attachments/:id/trash` ·
`GET my-tasks` · `GET search?q=` · `GET inbox?filter=` · `GET inbox/count` · `POST inbox/read` ·
`POST inbox/:id/unread` · `POST inbox/archive` · `GET|POST filters` · `POST filters/:id/archive` ·
`POST integrations/requests` · `GET ops/health` (token) · `GET|PUT ops/roles` (app owners, from Ops).
