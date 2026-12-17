// Telegram's rich messages (Bot API 10.1+, sendRichMessage): headings, tables, check lists, fold-out sections and
// buttons inside the message itself. These helpers write the HTML Telegram takes for them. Every value passed in is
// already HTML-escaped by the caller (esc), as everywhere else in the bot.
// A rich message is never the only way: telegram.sendRich falls back to the plain text version (see there).

const attr = (s) => String(s).replace(/&(?!(amp|lt|gt|quot);)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const br = (s) => String(s).replace(/\n/g, '<br>');
const clean = (xs) => (xs || []).filter((x) => x != null && x !== '' && x !== false);

export const h = (n, s) => `<h${n}>${s}</h${n}>`;
export const p = (s) => (s ? `<p>${br(s)}</p>` : '');
export const mark = (s) => `<mark>${s}</mark>`;
export const quote = (s) => (s ? `<blockquote>${br(s)}</blockquote>` : '');
export const footer = (s) => (s ? `<footer>${br(s)}</footer>` : '');
export const HR = '<hr/>';
// Two columns: what it is, and its value (bold, on the right).
// (A label's emoji stays on its line: on a phone a long value squeezed the first column and "🏨" stood above "Mehmonxona".)
export const kv = (rows) => { rows = clean(rows).filter((r) => r[1] != null && r[1] !== ''); return rows.length ? `<table compact>${rows.map(([k, v]) => `<tr><td>${String(k).replace(/^(\P{L}\S*) /u, '$1&nbsp;')}</td><td align="right"><b>${v}</b></td></tr>`).join('')}</table>` : ''; };
// Lines of one paragraph. A list of facts reads tighter this way: on a phone a table row is twice as tall as a line of text.
export const lines = (xs) => { xs = clean(xs); return xs.length ? `<p>${xs.join('<br>')}</p>` : ''; };
// A plain table: rows of cells.
export const table = (rows) => (rows.length ? `<table compact>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>` : '');
export const list = (items) => { items = clean(items); return items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>` : ''; };
// Steps with tick boxes: done ones ticked, the current one in bold.
export const checklist = (items) => `<ul>${items.map((i) => `<li><input type="checkbox"${i.state === 'done' ? ' checked' : ''}>${i.state === 'now' ? `<b>${i.label}</b>` : i.label}</li>`).join('')}</ul>`;
export const details = (summary, inner, open = true) => `<details${open ? ' open' : ''}><summary>${summary}</summary>${inner}</details>`;

// Buttons inside the message, from the same rows the keyboards use (telegram.kb): [label, callback data or link, colour].
export function buttons(markup) {
  const rows = markup?.reply_markup?.inline_keyboard || markup?.inline_keyboard || [];
  return rows.map((r) => `<tg-button-row>${r.map((b) => (b.url
    ? `<tg-button type="url" url="${attr(b.url)}">${attr(b.text)}</tg-button>`
    : `<tg-button type="callback_data"${b.style ? ` style="${b.style}"` : ''} data="${attr(b.callback_data)}">${attr(b.text)}</tg-button>`)).join('')}</tg-button-row>`).join('');
}

// A message written for sendMessage (HTML with line breaks) as rich blocks: paragraphs, and its quote blocks.
export function fromText(text) {
  return String(text || '').split(/(<blockquote(?: expandable)?>[\s\S]*?<\/blockquote>)/).map((part) => (part.startsWith('<blockquote')
    ? br(part.replace(/^<blockquote[^>]*>\n?/, '<blockquote>').replace(/\n?<\/blockquote>$/, '</blockquote>'))
    : part.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).map((x) => `<p>${br(x)}</p>`).join(''))).join('');
}

// The labels of the callback buttons in a rich message Telegram sent back (for the chat log and for removing them).
export const richButtons = (blocks) => (blocks || []).flatMap((b) => (b.type === 'buttons' ? b.buttons : richButtons(b.blocks || (b.items || []).flatMap((i) => i.blocks || []))));
// The same blocks without the rows of callback buttons (link buttons stay): what is left after a button was used.
export const withoutButtons = (blocks) => (blocks || []).filter((b) => b.type !== 'buttons' || b.buttons.every((k) => k.url)).map((b) => (Array.isArray(b.blocks) ? { ...b, blocks: withoutButtons(b.blocks) } : b));
