// Email (Resend, the platform's email service: overyondr-website-v1 docs/PLATFORM.md §6). The ONE way this app sends
// email: notify().
//   - Sent only when EMAIL_ENABLED is "on" AND the RESEND_API_KEY secret is set; until then nothing is sent (people
//     still see everything in the Inbox).
//   - From MAIL_FROM ("Yondr Tasks" <tasks@overyondrdev.com>), one message per person.
//   - Staging twin (STAGING = "1"): nothing is sent; every email is kept in the staging Outbox (src/staging.js).
// What is emailed follows the platform's email rule (src/emailrule.js): asks to act right away (and at most two
// reminders), @mentions 10 minutes later if unread, and roundups as each person chose (src/jobs.js). Every email has a
// subject naming the task and what is needed, one button, a plain-text part, why it was sent, a link to Email
// settings, List-Unsubscribe headers (one click for optional kinds), From this app, Reply-To the person who acted.
import { captureEmails, isStaging } from './staging.js';
import { trimSlashes } from './util.js';

export const RESEND_API = 'https://api.resend.com/emails/batch';
export const emailEnabled = (env) => env.EMAIL_ENABLED === 'on' && !!env.RESEND_API_KEY;
export const appUrl = (env, path = '/') => `${trimSlashes(env.APP_URL || 'https://tasks.overyondrdev.com')}${path}`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Send emails. messages = [{ to, kind, subject, title, intro, items: [{ label, note?, path }], path, cta, why,
 *   replyTo?, headers? }].
 * Returns how many were handed to Resend (or the Outbox). Never throws.
 */
export async function notify(env, messages) {
  const list = messages.filter((m) => m && m.to);
  if (!list.length) return 0;
  try {
    const rendered = list.map((m) => ({ ...m, ...renderEmail(env, m) }));
    if (isStaging(env)) { await captureEmails(env, rendered.map((m) => ({ kind: m.kind, to: m.to, subject: m.subject, text: m.text, html: m.html }))); return rendered.length; }
    if (!emailEnabled(env)) return 0;
    const fromName = String(env.MAIL_FROM_NAME || 'Yondr Tasks').replace(/["<>]/g, '');
    const from = `${fromName} <${env.MAIL_FROM || 'tasks@overyondrdev.com'}>`;
    for (let i = 0; i < rendered.length; i += 100) {
      const batch = rendered.slice(i, i + 100).map((m) => ({ from, to: [m.to], subject: m.subject, html: m.html, text: m.text,
        ...(m.replyTo && m.replyTo !== m.to ? { reply_to: [m.replyTo] } : {}), ...(m.headers ? { headers: m.headers } : {}),
        tags: [{ name: 'kind', value: String(m.kind).replace(/[^\w-]/g, '_') }] }));
      const res = await fetch(RESEND_API, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': `tasks-${rendered[i].kind}-${rendered[i].ref || ''}-${i}`.slice(0, 256) },
        body: JSON.stringify(batch),
      });
      if (!res.ok) console.error('resend', res.status, (await res.text()).slice(0, 500));
    }
    return rendered.length;
  } catch (e) {
    console.error('notify failed', e && e.message);
    return 0;
  }
}

/** The email: HTML (inline styles, as email needs) and plain text. */
export function renderEmail(env, m) {
  const url = appUrl(env, m.path || '/');
  const items = (m.items || []).slice(0, 20);
  const html = `<!doctype html><html><body style="margin:0;background:#FAFBF7;font-family:'Inter Tight',Arial,sans-serif;color:#1E1E1E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFBF7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E7ECDF;border-radius:16px;overflow:hidden">
<tr><td style="background:#1C300B;padding:18px 28px;color:#F4F9D1;font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:600">Yondr · Tasks</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 12px;font-family:Fraunces,Georgia,serif;font-weight:500;font-size:24px;line-height:1.25;color:#1C300B">${esc(m.title)}</h1>
${m.intro ? `<p style="margin:0 0 16px;font-size:16px;line-height:1.5">${esc(m.intro)}</p>` : ''}
${items.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px">${items.map((it) => `<tr><td style="padding:10px 0;border-top:1px solid #E7ECDF">
<a href="${esc(appUrl(env, it.path || '/'))}" style="color:#1C300B;font-weight:700;text-decoration:none">${esc(it.label)}</a>${it.note ? `<div style="color:#4F6B35;font-size:14px;margin-top:2px">${esc(it.note)}</div>` : ''}</td></tr>`).join('')}</table>` : ''}
<a href="${esc(url)}" style="display:inline-block;background:#1C300B;color:#F4F9D1;text-decoration:none;font-weight:700;font-size:15px;padding:12px 20px;border-radius:999px">${esc(m.cta || 'Open Yondr Tasks')}</a>
<p style="margin:24px 0 0;color:#4F6B35;font-size:13px;line-height:1.5">${esc(m.why || 'You’re getting this because it needs you.')}</p>
<p style="margin:8px 0 0;color:#4F6B35;font-size:13px;line-height:1.5">Choose what Yondr Tasks emails you in <a href="${esc(appUrl(env, '/settings#email'))}" style="color:#4F6B35">Email settings</a>.</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [m.title, '', m.intro || '', ...items.map((it) => `- ${it.label}${it.note ? ` (${it.note})` : ''}: ${appUrl(env, it.path || '/')}`), '', `${m.cta || 'Open Yondr Tasks'}: ${url}`, '',
    m.why || 'You’re getting this because it needs you.', `Email settings: ${appUrl(env, '/settings#email')}`].join('\n');
  return { html, text, subject: String(m.subject || m.title).slice(0, 200) };
}
