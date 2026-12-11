// App settings, changed by app owners only (Settings → "For app owners"), stored in the settings table:
//   ai_enabled        AI help on or off (on by default; costs are capped per person per day, src/ai.js)
//   ai_daily_limit    AI requests per person per day (answers from the cache don't count)
//   ical_enabled      private calendar feeds (iCal links) on or off (off until the owner turns them on)
//   slack_enabled     Slack on or off (off; works only once the Slack secrets exist, docs/INTEGRATIONS.md)
// What the page needs to know (which features to show) comes with GET /api/me as `features`.
import { forbidden } from './http.js';
import { pushReady } from './webpush.js';
import { audit, nowIso } from './util.js';

export const APP_DEFAULTS = { ai_enabled: true, ai_daily_limit: 20, ical_enabled: false, slack_enabled: false };
const KEYS = Object.keys(APP_DEFAULTS);

export const slackReady = (env) => !!(env && env.SLACK_SIGNING_SECRET && env.SLACK_BOT_TOKEN);

export async function appSettings(env) {
  const { results } = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${KEYS.map(() => '?').join(',')})`).bind(...KEYS).all();
  const out = { ...APP_DEFAULTS };
  for (const r of results) {
    if (typeof APP_DEFAULTS[r.key] === 'boolean') out[r.key] = r.value === '1';
    else if (typeof APP_DEFAULTS[r.key] === 'number') { const n = Number(r.value); if (Number.isInteger(n)) out[r.key] = n; }
  }
  return out;
}

/** The features this deployment can offer right now (settings AND the secrets/bindings they need). */
export async function features(env) {
  const s = await appSettings(env);
  return { ai: s.ai_enabled && !!env.AI, ical: s.ical_enabled, slack: s.slack_enabled && slackReady(env), push: pushReady(env) };
}

export async function getAppSettings(env, user) {
  return {
    settings: await appSettings(env), can_edit: user.app === 'owner',
    ready: { ai: !!env.AI, slack: slackReady(env), push: pushReady(env), email: env.EMAIL_ENABLED === 'on' && !!env.RESEND_API_KEY },
  };
}

export async function putAppSettings(env, user, b) {
  if (user.app !== 'owner') throw forbidden('Only app owners can change this.');
  const ts = nowIso();
  const changes = {};
  for (const k of KEYS) {
    if (!(k in b)) continue;
    let v;
    if (typeof APP_DEFAULTS[k] === 'boolean') v = b[k] ? '1' : '0';
    else { const n = Number(b[k]); if (!Number.isInteger(n) || n < 0 || n > 500) continue; v = String(n); }
    changes[k] = v;
    await env.DB.prepare('INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .bind(k, v, user.email, ts).run();
  }
  if (Object.keys(changes).length) await audit(env.DB, user.email, 'app.settings', null, changes);
  return getAppSettings(env, user);
}
