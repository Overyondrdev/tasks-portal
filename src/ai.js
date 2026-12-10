// AI help (Workers AI, binding AI, a small model), only three things, always as a preview the person accepts:
//   checklist   turn a task's brief into checklist items or subtasks          POST /api/ai/checklist { task_id }
//   thread      summarise a long comment thread                                POST /api/ai/thread { task_id }
//   catch_up    "What changed while I was away?" on My Tasks or a project       POST /api/ai/catch-up { project_id?, since }
// Rules: the answer is a draft, marked "AI draft" in the page, and nothing is changed until the person accepts it (then
// the ordinary API adds the items). The prompt tells the model to use only what it is given; catch-up also returns the
// plain list of changes it was given, so the person can check. Costs stay small: answers are cached per input hash
// (a cached answer is free and doesn't count), each person has a daily limit, and app owners can turn it off
// (src/appsettings.js). The input is only what the person can already see in the project: task text, comments, history.
import { projectAccess, taskAccess, visibleProjects } from './access.js';
import { appSettings } from './appsettings.js';
import { bad, HttpError } from './http.js';
import { namesFor } from './people.js';
import { plainText } from '../public/js/text.js';
import { nowIso, parseJson, sha256Hex, str } from './util.js';
import { todayIn } from '../public/js/dates.js';

export const MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
const PROMPT_VERSION = 2;
const RULE = 'Use only the information given. Never add names, dates, numbers, facts or claims that are not in it. If the text is too thin, say so in one short line.';

async function gate(env, user) {
  const s = await appSettings(env);
  if (!s.ai_enabled) throw new HttpError(403, 'AI help is turned off. An app owner can turn it on in Settings.');
  if (!env.AI) throw new HttpError(503, 'AI help isn’t available here.');
  return s;
}

/** Run the model once per distinct input (cache), within the person's daily limit. Returns { text, cached }. */
export async function runAi(env, user, kind, system, input, { maxTokens = 400 } = {}) {
  const s = await gate(env, user);
  const hash = await sha256Hex(`${PROMPT_VERSION}|${MODEL}|${kind}|${system}|${input}`);
  const hit = await env.DB.prepare('SELECT output FROM ai_cache WHERE hash = ?').bind(hash).first();
  if (hit) return { text: hit.output, cached: true };
  const day = todayIn('UTC');
  const used = await env.DB.prepare('SELECT uses FROM ai_usage WHERE email = ? AND day = ?').bind(user.email, day).first();
  if (used && used.uses >= s.ai_daily_limit) throw new HttpError(429, `You’ve used today’s AI help (${s.ai_daily_limit}). It resets tomorrow.`);
  await env.DB.prepare('INSERT INTO ai_usage (email, day, uses) VALUES (?, ?, 1) ON CONFLICT(email, day) DO UPDATE SET uses = uses + 1').bind(user.email, day).run();
  let out;
  try {
    out = await env.AI.run(MODEL, { messages: [{ role: 'system', content: `${system} ${RULE}` }, { role: 'user', content: input }], max_tokens: maxTokens, temperature: 0.2 });
  } catch (e) {
    console.error('ai failed', e && e.message);
    throw new HttpError(502, 'AI help didn’t answer. Try again in a minute.');
  }
  const text = String((out && (out.response || (out.result && out.result.response))) || '').trim().slice(0, 4000);
  if (!text) throw new HttpError(502, 'AI help didn’t answer. Try again in a minute.');
  await env.DB.prepare('INSERT OR REPLACE INTO ai_cache (hash, kind, output, created_at) VALUES (?, ?, ?, ?)').bind(hash, kind, text, nowIso()).run();
  return { text, cached: false };
}

/** Lines → clean list items (no bullets or numbers), at most `max`. */
export function toItems(text, max = 12) {
  return String(text || '').split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•–]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim())
    .filter((l) => l && l.length <= 200 && !/^(here (is|are)|checklist|sure|okay)\b/i.test(l) && !/:$/.test(l))
    .slice(0, max);
}

export async function aiChecklist(env, user, b) {
  const { task } = await taskAccess(env, user, str(b.task_id, 40), 'edit');
  const brief = plainText(task.description || '').trim();
  if (brief.length < 20) throw bad('Write a short brief in the description first (a sentence or two).');
  const { text, cached } = await runAi(env, user, 'checklist',
    'You turn a marketing task brief into a short checklist of concrete next steps. Reply with one step per line, no numbering, at most 10 lines, each under 12 words, in plain English.',
    `Task: ${task.title}\n\nBrief:\n${brief.slice(0, 6000)}`);
  const items = toItems(text, 10);
  if (!items.length) throw new HttpError(502, 'AI help couldn’t find steps in this brief.');
  return { items, cached, ai_draft: true, model: MODEL };
}

export async function aiThread(env, user, b) {
  const { task } = await taskAccess(env, user, str(b.task_id, 40), 'view');
  const { results } = await env.DB.prepare('SELECT author_email, body, created_at FROM comments WHERE task_id = ? AND trashed_at IS NULL ORDER BY created_at, id LIMIT 200').bind(task.id).all();
  if (results.length < 4) throw bad('There are only a few comments; read them as they are.');
  const names = await namesFor(env, results.flatMap((c) => [c.author_email, ...[...c.body.matchAll(/@\{([^}]+)\}/g)].map((m) => m[1])]));
  const first = (e) => (names.get(e) || '').split(' ')[0] || 'Someone';
  const thread = results.map((c) => `${first(c.author_email)} (${c.created_at.slice(0, 10)}): ${plainText(c.body, (e) => names.get(e) || e)}`).join('\n').slice(-8000);
  const { text, cached } = await runAi(env, user, 'thread',
    'You summarise a comment thread on a marketing task for someone who missed it. Reply with 2 to 5 short bullet lines: what was decided, what is still open, who is doing what next. Use first names as written.',
    `Task: ${task.title}\n\nComments, oldest first:\n${thread}`);
  return { summary: toItems(text, 6), cached, ai_draft: true, comments: results.length, model: MODEL };
}

const STATUS_WORD = { todo: 'To do', doing: 'Doing', review: 'Review', done: 'Done' };
/** One factual line per history entry: who, what exactly, which task, when. */
function line(r, who, nameOf) {
  const d = parseJson(r.detail, {});
  const t = `“${r.title}”`;
  const as = r.action === 'auto' ? d.as : r.action;
  const by = r.action === 'auto' ? 'An automation' : who;
  switch (as) {
    case 'created': return `${by} added ${t}`;
    case 'completed': return `${by} marked ${t} done`;
    case 'reopened': return `${by} reopened ${t}`;
    case 'assigned': return d.to ? `${by} assigned ${t} to ${nameOf(d.to)}` : `${by} removed the assignee of ${t}`;
    case 'moved': return `${by} moved ${t} to another section`;
    case 'moved_project': return `${by} moved ${t} to ${d.to_name || 'another project'}`;
    case 'trashed': return `${by} trashed ${t}`;
    case 'restored': return `${by} restored ${t}`;
    case 'attached': return `${by} attached a file to ${t}`;
    case 'linked': return `${by} linked “${d.title}” to ${t}`;
    case 'link_status': return `“${d.title}” on ${t} is now ${d.status || 'without a status'}`;
    case 'changed':
      if (d.field === 'status') return `${by} set ${t} to ${STATUS_WORD[d.to] || d.to}`;
      if (d.field === 'due_date') return d.to ? `${by} set ${t} due ${d.to}` : `${by} removed the due date of ${t}`;
      if (d.field === 'priority') return `${by} set ${t} to ${d.to} priority`;
      if (d.field === 'title') return `${by} renamed a task to ${t}`;
      if (d.field === 'description') return `${by} edited the description of ${t}`;
      return `${by} changed ${t}`;
    default: return `${by} updated ${t}`;
  }
}

/**
 * What changed while I was away: other people's changes since `since` on my tasks (assigned to me or followed) or in
 * one project. Few changes → just the list (no AI, no cost). Returns { changes: [line], summary?: [line] }.
 */
export async function aiCatchUp(env, user, b) {
  const since = typeof b.since === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(b.since) ? b.since : new Date(Date.now() - 3 * 86400000).toISOString();
  let rows;
  if (b.project_id) {
    await projectAccess(env, user, str(b.project_id, 40));
    rows = (await env.DB.prepare(`SELECT a.actor, a.action, a.detail, a.created_at, t.title FROM activity a JOIN tasks t ON t.id = a.task_id
      WHERE a.project_id = ? AND a.created_at > ? AND a.actor != ? AND t.trashed_at IS NULL ORDER BY a.id DESC LIMIT 120`).bind(str(b.project_id, 40), since, user.email).all()).results;
  } else {
    const visible = new Set((await visibleProjects(env, user)).map((p) => p.id));
    rows = (await env.DB.prepare(`SELECT a.actor, a.action, a.detail, a.created_at, a.project_id, t.title FROM activity a JOIN tasks t ON t.id = a.task_id
      WHERE a.created_at > ? AND a.actor != ? AND t.trashed_at IS NULL
      AND (t.assignee_email = ? OR EXISTS (SELECT 1 FROM task_followers f WHERE f.task_id = t.id AND f.email = ?)) ORDER BY a.id DESC LIMIT 120`)
      .bind(since, user.email, user.email, user.email).all()).results.filter((r) => visible.has(r.project_id));
  }
  const emails = rows.flatMap((r) => [r.actor, parseJson(r.detail, {}).to]).filter((a) => typeof a === 'string' && a.includes('@'));
  const names = await namesFor(env, emails);
  const nameOf = (e) => names.get(e) || e;
  const changes = rows.map((r) => `${line(r, r.actor.includes('@') ? nameOf(r.actor) : 'Automation', nameOf)} (${r.created_at.slice(0, 10)})`);
  if (changes.length < 6) return { changes, summary: null, since, ai_draft: false };
  const { text, cached } = await runAi(env, user, 'catch_up',
    'You tell a marketing team member what changed on their work while they were away. Reply with 3 to 6 short bullet lines, most important first (things done, things assigned to them, new work). Say only what the lines say.',
    `Changes, newest first:\n${changes.slice(0, 80).join('\n')}`);
  return { changes, summary: toItems(text, 6), cached, since, ai_draft: true, model: MODEL };
}
