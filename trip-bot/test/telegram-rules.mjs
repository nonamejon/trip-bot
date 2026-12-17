// What the real Telegram Bot API would reject: bad HTML, over-long text, oversized button data, bad commands.
// Shared by test/run.mjs and test/live.mjs.

const HTML_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler', 'span']);
function checkHtml(text) {
  if (text.length > 4096) return `message is too long (${text.length})`;
  const stack = [];
  const rest = text.replace(/<(\/?)([a-z-]+)(?:\s[^<>]*)?>/g, (m, close, tag) => {
    if (!HTML_TAGS.has(tag)) { stack.push('!' + tag); return ''; }
    if (close) { if (stack.pop() !== tag) stack.push('!unbalanced ' + tag); } else stack.push(tag);
    return '';
  });
  if (stack.length) return 'bad or unbalanced HTML tags: ' + stack.join(',');
  if (/[<>]/.test(rest)) return 'unescaped < or >';
  if (/&(?!(lt|gt|amp|quot|#\d+);)/.test(rest)) return 'unescaped &';
  return null;
}
// A rich message (sendRichMessage, HTML style): only the tags Telegram lists, properly nested, text escaped,
// every button with a label and 1-64 bytes of data or a link.
const RICH_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'code', 'mark', 'sub', 'sup', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'footer', 'ul', 'ol', 'li',
  'blockquote', 'aside', 'cite', 'table', 'caption', 'tr', 'th', 'td', 'details', 'summary', 'tg-button', 'tg-button-row', 'tg-spoiler', 'tg-time']);
const RICH_VOID = new Set(['br', 'hr', 'input']);
export function checkRich(html) {
  if (!html || !String(html).trim()) return 'rich message is empty';
  const stack = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z-]+(?:="[^"<>]*")?)*)\s*(\/?)>/g)) {
    const [, close, name, attrs] = m;
    if (RICH_VOID.has(name)) continue;
    if (!RICH_TAGS.has(name)) return `rich: tag <${name}> is not supported`;
    if (close) { if (stack.pop() !== name) return `rich: </${name}> does not close the open tag`; continue; }
    stack.push(name);
    if (name === 'tg-button') {
      const type = /type="([^"]*)"/.exec(attrs)?.[1], data = /data="([^"]*)"/.exec(attrs)?.[1], url = /url="([^"]*)"/.exec(attrs)?.[1];
      if (type === 'callback_data' && (!data || Buffer.byteLength(data.replace(/&amp;/g, '&')) > 64)) return 'rich: BUTTON_DATA_INVALID ' + data;
      if (type === 'url' && !/^https?:\/\/[^\s]+$/.test(url || '')) return 'rich: BUTTON_URL_INVALID ' + url;
      if (!['callback_data', 'url'].includes(type)) return 'rich: button type ' + type;
      const style = /style="([^"]*)"/.exec(attrs)?.[1];
      if (style && !['danger', 'success', 'primary', 'link'].includes(style)) return 'rich: BUTTON_STYLE_INVALID ' + style;
    }
  }
  if (stack.length) return `rich: <${stack.at(-1)}> is not closed`;
  if (/<tg-button[^>]*>\s*<\/tg-button>/.test(html)) return 'rich: button text is empty';
  // Seen on a phone (2026-12-17): a table cell that holds only an emoji is drawn several lines tall.
  if (/<td[^>]*>(?:<\/?(?:b|i|mark)>)*\p{Extended_Pictographic}\uFE0F?(?:<\/?(?:b|i|mark)>)*<\/td>/u.test(html)) return 'rich: a table cell holds only an emoji';
  // House rule, not Telegram's: buttons end the message. Text under a row of buttons leaves a gap on both sides of it.
  if (html.includes('<tg-button-row>') && !html.trimEnd().endsWith('</tg-button-row>')) return 'rich: something is written under the last buttons';
  const rest = html.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[a-zA-Z-]+(?:="[^"<>]*")?)*\s*\/?>/g, '');
  if (/[<>]/.test(rest)) return 'rich: unescaped < or >';
  if (/&(?!(lt|gt|amp|quot|apos|nbsp|hellip|mdash|ndash|lsquo|rsquo|ldquo|rdquo|#\d+);)/.test(html)) return 'rich: unescaped &';
  return null;
}
export function checkTelegram(method, p) {
  if (method === 'sendRichMessage') { const e = checkRich(p.rich_message?.html); if (e) return e; }
  if (method === 'sendMessage') {
    if (!p.text) return 'message text is empty';
    if (p.parse_mode === 'HTML') { const e = checkHtml(p.text); if (e) return e; }
  }
  if (p.caption) { // 1024 characters as shown (tags and link addresses do not count)
    if (p.parse_mode === 'HTML') { const e = checkHtml(p.caption); if (e) return e; }
    if (p.caption.replace(/<[^>]+>/g, '').replace(/&(lt|gt|amp|quot);/g, 'x').length > 1024) return 'caption is too long';
  }
  const rm = typeof p.reply_markup === 'string' ? JSON.parse(p.reply_markup) : p.reply_markup;
  for (const b of rm?.inline_keyboard?.flat() || []) {
    if (!b.text) return 'button text is empty';
    if (b.style != null && !['danger', 'success', 'primary'].includes(b.style)) return 'BUTTON_STYLE_INVALID ' + b.style;
    if (b.url) { if (!/^https?:\/\/[^\s]+$/.test(b.url) || b.url.length > 2048) return 'BUTTON_URL_INVALID ' + b.url; continue; }
    if (!b.callback_data || Buffer.byteLength(b.callback_data) > 64) return 'BUTTON_DATA_INVALID ' + b.callback_data;
  }
  for (const b of rm?.keyboard?.flat() || []) if (!b.text) return 'keyboard button text is empty';
  if (method === 'setMyCommands') for (const c of p.commands) if (!/^[a-z0-9_]{1,32}$/.test(c.command) || !c.description || c.description.length > 256) return 'bad command ' + c.command;
  return null;
}

