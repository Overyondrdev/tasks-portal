// Simple rich text for descriptions and comments: **bold**, *italic*, lists ("- " or "1. "), links ([text](https://…)
// and bare https:// addresses) and @mentions. Stored as plain text (what people typed), rendered here with every
// character escaped first, so stored text can never inject markup. Shared by the Worker (mentions) and the browser.
//
// A mention is stored as @{email} (the browser turns "@Bea Brand" picked from the list into that), and shown as the
// person's name.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
export const MENTION_RE = /@\{([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\}/gi;

/** The email addresses mentioned in a text (lower case, unique). */
export function mentionsIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(MENTION_RE)) out.add(m[1].toLowerCase());
  return [...out];
}

/** Plain text for previews, emails and the Inbox: mentions as @Name, no markup characters. */
export function plainText(text, nameOf = (e) => e) {
  return String(text || '').replace(MENTION_RE, (_, e) => `@${nameOf(e.toLowerCase())}`)
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1$2').replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1');
}

const SAFE_URL = /^https?:\/\/[^\s<>"']+$/i;

function inline(line, nameOf) {
  // Escape everything first; then add the few marks we allow, matching only escaped text.
  let s = esc(line);
  const links = [];
  s = s.replace(/\[([^\]]{1,200})\]\((https?:\/\/[^)\s]{1,2000})\)/g, (m, label, url) => {
    const raw = url.replace(/&amp;/g, '&');
    if (!SAFE_URL.test(raw)) return m;
    links.push(`<a href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return `\u0000${links.length - 1}\u0000`;
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]{2,2000})/g, (m, pre, url) => {
    const clean = url.replace(/[).,;:!?]+$/, '');
    const tail = url.slice(clean.length);
    const raw = clean.replace(/&amp;/g, '&');
    if (!SAFE_URL.test(raw)) return m;
    links.push(`<a href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${clean}</a>`);
    return `${pre}\u0000${links.length - 1}\u0000${tail}`;
  });
  s = s.replace(/@\{([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\}/gi, (_, e) => `<span class="mention" data-email="${esc(e.toLowerCase())}">@${esc(nameOf(e.toLowerCase()))}</span>`);
  s = s.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => links[Number(i)]);
}

/** Text → safe HTML (paragraphs, lists, bold, italic, links, mentions). */
export function renderRich(text, nameOf = (e) => e) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = null; // 'ul' | 'ol'
  let para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map((l) => inline(l, nameOf)).join('<br>')}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of lines) {
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const kind = ul ? 'ul' : 'ol';
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((ul || ol)[1], nameOf)}</li>`);
    } else if (!line.trim()) {
      flushPara(); closeList();
    } else {
      closeList(); para.push(line);
    }
  }
  flushPara(); closeList();
  return out.join('');
}
