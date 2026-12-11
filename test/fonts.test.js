// The brand fonts (Exposure, Milling; 205TF): served from the read-only YONDR_FONTS bucket at /fonts/*, only to a
// signed-in person, only known files, never as a download (src/yondr-fonts.js; handbook 13 "Brand type").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { YONDR_FONT_FILES } from '../src/yondr-fonts.js';
import { call, fakeR2, makeEnv } from './helpers.js';

const FONT = '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2';

async function envWithFonts() {
  const fonts = fakeR2();
  for (const f of YONDR_FONT_FILES) await fonts.put(f.slice(1), new Uint8Array([119, 79, 70, 50]));
  fonts.get = ((get) => async (key) => { const o = await get(key); return o && { ...o, httpEtag: '"f"' }; })(fonts.get);
  return makeEnv({ YONDR_FONTS: fonts });
}

test('a signed-in person gets a brand font, same-origin and cached for good; never as an attachment', async () => {
  const r = await call(await envWithFonts(), FONT);
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get('content-type'), 'font/woff2');
  assert.equal(r.res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(r.res.headers.get('access-control-allow-origin'), null);
  assert.equal(r.res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(r.res.headers.get('content-disposition'), null);
});

test('signed out: the sign-in redirect, never the font (nor the type stylesheet)', async () => {
  const env = await envWithFonts();
  const r = await call(env, FONT, { as: null });
  assert.equal(r.status, 302);
  assert.match(r.res.headers.get('location'), /^https:\/\/auth\.overyondrdev\.com\/login/);
  assert.equal((await call(env, '/yondr-type.css', { as: null })).status, 302);
});

test('unknown files, other methods and a missing bucket answer 404 (or 405)', async () => {
  const env = await envWithFonts();
  assert.equal((await call(env, '/fonts/205tf-milling-other.woff2')).status, 404);
  assert.equal((await call(env, '/fonts/')).status, 404);
  assert.equal((await call(env, FONT, { method: 'POST' })).status, 405);
  assert.equal((await call(await makeEnv(), FONT)).status, 404);
});

test('the app loads the shared type stylesheet first; every font it names is one the Worker serves', async () => {
  const env = await envWithFonts();
  const page = (await call(env, '/')).text;
  const typeAt = page.search(/<link rel="stylesheet" href="\/yondr-type\.css\?v=[0-9a-f]{16}" \/>/);
  assert.ok(typeAt > 0 && typeAt < page.indexOf('href="/app.css'), 'yondr-type.css before app.css');
  for (const m of page.matchAll(/<link rel="preload" href="([^"]+)" as="font"/g)) assert.ok(YONDR_FONT_FILES.includes(m[1]), m[1]);
  const css = await call(env, '/yondr-type.css');
  assert.equal(css.status, 200);
  assert.match(css.res.headers.get('content-type'), /text\/css/);
  const urls = [...css.text.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 10);
  for (const u of urls) assert.ok(YONDR_FONT_FILES.includes(u), u);
  // Fonts are same-origin (font-src 'self'); the service worker leaves them to the browser's private HTTP cache.
  assert.match(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), /font-src 'self'/);
  const sw = (await call(env, '/sw.js', { as: null })).text;
  assert.match(sw, /'\/yondr-type\.css\?v=[0-9a-f]{16}'/);
  assert.doesNotMatch(sw, /'\/fonts\//);
});
