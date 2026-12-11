// Slack (built, OFF until connected: docs/INTEGRATIONS.md). Works only when BOTH secrets exist (SLACK_SIGNING_SECRET,
// SLACK_BOT_TOKEN) AND an app owner turned Slack on in Settings (src/appsettings.js); otherwise /slack/* is a 404.
//   POST /slack/commands       the /task slash command: "/task Book the venue fri #events" → a task in your own list
//   POST /slack/interactivity  the message shortcut "Create task from message" → a task with the message and its link
//   slackDm()                  "needs you" alerts as a Slack DM instead of an email (per person, src/jobs.js)
// Every request from Slack is checked with its signing secret (v0 HMAC-SHA256 of "v0:<timestamp>:<body>", timestamp
// within 5 minutes, constant-time compare) before anything is read. The Slack user is matched to Yondr Tasks by the
// email on their Slack profile (users:read.email), which must be an allowed Yondr address of someone who already has a
// workspace here. Tasks go to that person's own list ("My own tasks"), assigned to them, so nobody can add work to
// projects through Slack that they couldn't add in the app.
import { appSettings, slackReady } from './appsettings.js';
import { appRoleOf } from './access.js';
import { createTask } from './tasks.js';
import { captureEmails, isStaging } from './staging.js';
import { appUrl } from './notify.js';
import { cleanEmails, quietly } from './util.js';
import { parseQuickAdd, todayIn, dueLabel } from '../public/js/dates.js';

const SLACK_API = 'https://slack.com/api/';
const te = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export async function slackOn(env) {
  return slackReady(env) && (await appSettings(env)).slack_enabled;
}

/** Is this body really from Slack? (Exported for tests.) */
export async function verifySlack(env, headers, body, now = Date.now()) {
  const ts = headers.get('x-slack-request-timestamp') || '';
  const sig = headers.get('x-slack-signature') || '';
  if (!/^\d{9,11}$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300 || !/^v0=[0-9a-f]{64}$/.test(sig)) return false;
  const key = await crypto.subtle.importKey('raw', te.encode(env.SLACK_SIGNING_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = `v0=${hex(await crypto.subtle.sign('HMAC', key, te.encode(`v0:${ts}:${body}`)))}`;
  let r = 0;
  for (let i = 0; i < want.length; i++) r |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return r === 0;
}

async function slackApi(env, method, params, { fetcher = fetch } = {}) {
  const res = await fetcher(SLACK_API + method, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) console.error('slack api', method, data.error || res.status);
  return data;
}
async function slackGet(env, method, params, { fetcher = fetch } = {}) {
  const res = await fetcher(`${SLACK_API}${method}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}` } });
  return res.json().catch(() => ({}));
}

/** The Yondr person behind a Slack user, or null. */
async function personFor(env, slackUserId, opts) {
  const info = await slackGet(env, 'users.info', { user: slackUserId }, opts);
  const email = info && info.ok && info.user && info.user.profile ? cleanEmails(info.user.profile.email || '', env)[0] : null;
  if (!email) return null;
  const member = await env.DB.prepare('SELECT 1 FROM workspace_members WHERE email = ? LIMIT 1').bind(email).first();
  return member ? { email, name: (info.user.profile.real_name || '').slice(0, 120) || null, app: await appRoleOf(env, email), slack: true } : null;
}

const json = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const ephemeral = (text) => json({ response_type: 'ephemeral', text });
const HELP = 'Add a task to your Yondr Tasks list: `/task Send the deck fri #sales !high`. Or use “Create task from message” in a message’s ⋯ menu.';

/** POST /slack/commands (form-encoded). */
export async function slackCommand(request, env, ctx, { fetcher } = {}) {
  const body = await request.text();
  if (!(await verifySlack(env, request.headers, body))) return new Response('Bad signature', { status: 401 });
  const f = new URLSearchParams(body);
  const text = (f.get('text') || '').trim();
  if (!text || text === 'help') return ephemeral(HELP);
  const user = await personFor(env, f.get('user_id') || '', { fetcher });
  if (!user) return ephemeral('Yondr Tasks doesn’t know your Slack account yet. Sign in at tasks.overyondrdev.com once, with the same email as Slack.');
  const tz = 'America/Los_Angeles';
  const q = parseQuickAdd(text, todayIn(tz));
  if (!q.title) return ephemeral(HELP);
  try {
    const t = await createTask(env, ctx, user, { title: q.title, due_date: q.due, priority: q.priority || undefined, tags: q.tags, assign_to_me: true });
    return ephemeral(`Added “${t.title}” to your tasks${t.due_date ? `, due ${dueLabel(t.due_date, todayIn(tz)).toLowerCase()}` : ''}. <${appUrl(env, `/t/${t.id}`)}|Open it>`);
  } catch (e) {
    return ephemeral(`Couldn’t add it: ${e.message}`);
  }
}

/** POST /slack/interactivity (form-encoded payload=JSON): the message shortcut. */
export async function slackInteractivity(request, env, ctx, { fetcher = fetch } = {}) {
  const body = await request.text();
  if (!(await verifySlack(env, request.headers, body))) return new Response('Bad signature', { status: 401 });
  let p;
  try { p = JSON.parse(new URLSearchParams(body).get('payload') || '{}'); } catch { return new Response('Bad payload', { status: 400 }); }
  if (p.type !== 'message_action' || p.callback_id !== 'create_task') return new Response('', { status: 200 });
  // Slack wants an answer within 3 seconds: answer now, do the work after, then reply in the conversation (ephemeral).
  const work = quietly('slack shortcut', async () => {
    const reply = (text) => (p.response_url && /^https:\/\/hooks\.slack\.com\//.test(p.response_url)
      ? fetcher(p.response_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ response_type: 'ephemeral', text }) }) : null);
    const user = await personFor(env, (p.user && p.user.id) || '', { fetcher });
    if (!user) return reply('Yondr Tasks doesn’t know your Slack account yet. Sign in at tasks.overyondrdev.com once, with the same email as Slack.');
    const msg = p.message || {};
    const link = p.channel && msg.ts ? await slackGet(env, 'chat.getPermalink', { channel: p.channel.id, message_ts: msg.ts }, { fetcher }) : null;
    const text = String(msg.text || '').replace(/\s+/g, ' ').trim();
    const title = (text.split(/(?<=[.!?])\s/)[0] || 'Follow up on a Slack message').slice(0, 120);
    const t = await createTask(env, ctx, user, {
      title, assign_to_me: true,
      description: [String(msg.text || '').slice(0, 4000), link && link.ok ? `From Slack: ${link.permalink}` : ''].filter(Boolean).join('\n\n'),
    });
    return reply(`Added “${t.title}” to your tasks. <${appUrl(env, `/t/${t.id}`)}|Open it>`);
  });
  if (ctx && ctx.waitUntil) ctx.waitUntil(work); else await work;
  return new Response('', { status: 200 });
}

/** A DM from the app's bot to a Yondr person (by email). Staging: kept in the Outbox, never sent. */
export async function slackDm(env, email, text, { fetcher } = {}) {
  if (isStaging(env)) { await captureEmails(env, [{ kind: 'slack', to: email, subject: '[Slack DM]', text }]); return true; }
  const u = await slackGet(env, 'users.lookupByEmail', { email }, { fetcher });
  if (!u || !u.ok || !u.user) return false;
  const r = await slackApi(env, 'chat.postMessage', { channel: u.user.id, text, unfurl_links: false }, { fetcher });
  return !!r.ok;
}
