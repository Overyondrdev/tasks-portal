## What changed

## Who is affected
<!-- The marketing team, project admins, workspace owners, other repos (Affects: …), or nobody yet. -->
Affects:

## Checks
- [ ] `npm run check`, `npm test`, `npm run deploy:dry` and `npm run e2e` pass
- [ ] Deployed to staging (`npm run deploy:staging`) and `npm run e2e:staging` is green (once staging exists)
- [ ] Schema changes are additive (`IF NOT EXISTS` / `ADDED_COLUMNS`, `SCHEMA_VERSION` bumped); nothing is deleted
- [ ] Sign-in on every request, roles enforced in the Worker, CSRF unchanged, or the change is explained here
- [ ] New alerts go through the Inbox (bundled) and stay calm; email only for action-needed items
- [ ] Every drag has a keyboard alternative; person fields use the shared directory picker
- [ ] Checked at desktop width and 375 px, keyboard only
- [ ] README / docs/SPEC.md / CLAUDE.md updated
- [ ] No secrets or personal email addresses
