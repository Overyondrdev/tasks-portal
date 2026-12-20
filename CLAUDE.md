# tasks-portal — instructions for Claude

**Start with the [overyondrdev.com Handbook](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/handbook/README.md)**:
the single source of truth for the platform. Read
[docs/PLATFORM.md](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/PLATFORM.md) before changing
sign-in, deploys, DNS or Cloudflare settings, and
[docs/OPERATIONS.md](https://github.com/Overyondrdev/overyondr-website-v1/blob/main/docs/OPERATIONS.md) for how
sessions work.

Yondr Tasks, the marketing team's task manager: Worker `yondr-tasks` on **tasks.overyondrdev.com** (live since
11 Dec 2026), D1 `yondr-tasks`, private R2 `yondr-tasks`. Product spec: `docs/SPEC.md`. README.md has the map, API, staging,
secrets and first deploy.

## Rules
- **Sign-in on everything** except `/robots.txt`, `/brand/*`, `/icons/*`, `/manifest.webmanifest`, `/sw.js`, the
  token-only `GET /api/ops/health`, Slack's signed `POST /slack/*` (src/slack.js; 404 until connected) and a person's
  secret calendar link `GET /cal/<secret>.ics` (src/ical.js; 404 until an owner turns it on) and the signed one-click
  unsubscribe `/email/unsubscribe?t=` (src/emailrule.js; only ever turns an optional email off). Pages → 302 to `loginUrl(request)`, API → 401 JSON. No Cloudflare Access fallback.
  `workers_dev` and `preview_urls` stay `false`.
- **Keep `src/yondr-session.js` byte-identical** to `overyondr-website-v1/auth/src/session.js` (CI compares).
- **CSRF**: every change needs `X-Yondr-Tasks: 1` and the site's own Origin (Ops only on `PUT /api/ops/roles`,
  Marketing Requests only on `POST /api/integrations/requests`). No CORS.
- **Roles are enforced in the Worker** (`src/access.js`); the page only hides. Can't see it = 404.
- **Data is additive**: new tables or nullable columns (`ADDED_COLUMNS`), bump `SCHEMA_VERSION` (and the fingerprint
  in `test/schema-fingerprint.json`). Nothing is hard-deleted: trash or archive; `DELETE` only on link tables
  (`scripts/check.mjs`). Stored files are never deleted. Locally `--local` only.
- **Alerts stay calm**: new alert kinds go through `src/inbox.js` (bundled), only to people directly concerned. Email
  follows the platform's email rule (handbook 06 "Emails to people") in `src/emailrule.js` and each person's Email
  settings (`src/prefs.js`: asks right away or twice a day, never off; mentions right away / roundup / off; everything
  else off / roundup); always through `notify()` in `src/notify.js`. Keep its tests (`test/email.test.js`,
  `test/email-choices.test.js`). Update docs/SPEC.md "Alerts".
- **Service worker** caches the app shell only; `/api/`, `/files/`, `/__staging` stay network-only (`npm run check`).
- **Staging** (`src/staging.js`, `src/staging-roles.js`: the owner's role bar and walkthrough): everything staging-only
  behind `STAGING = "1"`, only in `env.staging` (`npm run check:staging`); production answers 404 (keep the tests). Fictional people only (`src/test-people.js`); never copy production data.
- **Automations never loop** (src/automations.js, `canFire`): rule changes carry their chain; keep the guard and its
  tests. New presets go in `public/js/rules.js`, src/automations.js and docs/SPEC.md "Automations".
- **AI help** is always a preview the person accepts, marked "AI draft", cached and capped (src/ai.js); never a
  silent edit, never more input than the person can see.
- **Front end**: plain ES modules, no framework or build step; render with the escaping `html` template and
  `render()` from `public/js/core.js` (no `innerHTML` elsewhere, no inline scripts or `style=`). Yondr UI tokens
  (handbook 13) and the brand type (Exposure + Milling) from the shared `public/yondr-type.css`; `src/yondr-fonts.js`
  serves `/fonts/*` from R2 after the sign-in; both are unchanged copies (CI compares); font files never in the repo. Every drag has a keyboard alternative. Accessible, works at 375 px, `prefers-reduced-motion`.
- **Person fields use the shared directory picker** (`data-people`); no `<datalist>`s or staff dropdowns.
- **Never commit secrets, personal email addresses or client data** (the repository may be public). Tests use the
  fictional people in `scripts/check.mjs`. `DEV_EMAIL` only in `.dev.vars`.
- No runtime dependencies (ask first). Dev dependencies: `wrangler` and `@playwright/test` only. Keep `public/` < 1 MB.
- `e2e/layout.mjs` is a byte-identical copy of overyondr-website-v1 `scripts/layout.mjs`: never edit it here.
- **Docs move with code**: README.md, docs/SPEC.md (and the handbook in overyondr-website-v1) in the same PR.

## How to ship a change
1. Branch from `main` (`feature/<name>`, `fix/<thing>`).
2. `npm ci` (first time), `npm run check`, `npm test`, `npm run deploy:dry`, and `npm run e2e` (local twin). All must
   pass. Look at it at desktop width and 375 px.
3. Staging first (once it exists): `npm run deploy:staging`, `npm run e2e:staging`.
4. Commit, push, open a PR into `main` with `.github/pull_request_template.md`. Never push or force-push `main`.
5. Live since 11 Dec 2026: follow OPERATIONS.md §2 (merge when ready, then `npm run deploy` and check it; ask first
   for DNS/Access, domains, new secrets, deleting data).
