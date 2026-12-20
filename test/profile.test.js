// Owner, 20 Dec 2026: "my profile access should be through my profile picture in the bottom of the nav". The picture at
// the foot of the sidebar opens Your profile, which shows Email settings in place; /settings (and /settings#email, in
// older emails) still get there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../public/js/settings.js', import.meta.url), 'utf8');

test('the picture at the foot of the sidebar links to /profile', () => {
  assert.match(app, /<a class="y-sb-me" href="\/profile" data-link/);
  assert.match(app, /else if \(path === '\/profile'\) renderSettings\(main\);/);
});

test('/settings (with its #email) opens /profile, keeping the hash', () => {
  assert.ok(app.includes("if (path === '/settings') { history.replaceState(null, '', `/profile${location.search}${location.hash}`); return route(); }"));
});

test('Your profile: the person first, then Email settings before anything else', () => {
  const head = page.indexOf('Your profile</h1>');
  const email = page.indexOf('id="email"');
  const board = page.indexOf('aria-labelledby="s-board"');
  assert.ok(head > 0 && email > head && board > email, 'header, then Email settings, then the rest');
});
