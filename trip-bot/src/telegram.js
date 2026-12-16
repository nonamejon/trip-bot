// Thin Telegram Bot API client.

import { isUser, plainLook, logEvent } from './util.js';
import { fromText, buttons } from './rich.js';

const api = (env, method) => `https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`;

export async function tg(env, method, params = {}) {
  const r = await fetch(api(env, method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  const j = await r.json().catch(() => ({ ok: false, description: 'HTTP ' + r.status }));
  if (!j.ok) throw new Error(`Telegram ${method} failed: ${j.description}`);
  return j.result;
}

// Upload a file we generated (PDF, .ics). Returns the sent Message.
export async function tgUpload(env, method, params, field, filename, bytes, mime) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(params)) if (v != null) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  fd.append(field, new Blob([bytes], { type: mime }), filename);
  const r = await fetch(api(env, method), { method: 'POST', body: fd });
  const j = await r.json().catch(() => ({ ok: false, description: 'HTTP ' + r.status }));
  if (!j.ok) throw new Error(`Telegram ${method} failed: ${j.description}`);
  return j.result;
}

// Download a file a user sent (voice note, PDF, photo). Bots can fetch files up to 20 MB.
export async function download(env, fileId) {
  const f = await tg(env, 'getFile', { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${f.file_path}`);
  if (!r.ok) throw new Error('Telegram file download failed: HTTP ' + r.status);
  return new Uint8Array(await r.arrayBuffer());
}

const plain = (html) => String(html ?? '').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
async function logOut(env, chatId, text, labels) {
  if (!env.DB || env.noChatLog || !isUser(env, chatId)) return;
  await env.DB.prepare('INSERT INTO chat_log (owner_id, dir, text, ts) VALUES (?, ?, ?, ?)')
    .bind(Number(chatId), 'out', (plain(text) + (labels.length ? `\n[buttons: ${labels.join(' | ')}]` : '')).slice(0, 2000), Date.now()).run().catch(() => {});
}

// A rich message (rich.js): headings, tables, buttons inside the message. `logText` is the same content as plain
// text, for the chat log. `fallback` sends that plain version: it is used when rich messages are off (RICH = "off"),
// when this person chose the plain look (/plain: an old Telegram app shows "not supported" for rich messages), and
// whenever Telegram refuses the rich one, so nobody is left without an answer.
export async function sendRich(env, chatId, html, logText, fallback, extra = {}) {
  if (env.RICH === 'off' || !html || await plainLook(env, chatId)) return fallback();
  let m;
  try { m = await tg(env, 'sendRichMessage', { chat_id: chatId, rich_message: { html }, ...extra }); } catch (e) {
    console.error('rich message', e);
    await logEvent(env, 'bot', 'rich_failed', null, String(e?.message || e).slice(0, 300)).catch(() => {});
    return fallback();
  }
  await logOut(env, chatId, logText, [...html.matchAll(/<tg-button type="callback_data"[^>]*>([^<]*)<\/tg-button>/g)].map((x) => plain(x[1])));
  return m;
}

export async function send(env, chatId, text, extra = {}) {
  // A message with buttons under it goes as a rich message with the buttons inside it.
  if (extra.reply_markup?.inline_keyboard?.length && env.RICH !== 'off') {
    const { reply_markup, ...rest } = extra;
    return sendRich(env, chatId, fromText(text) + buttons(reply_markup), text, () => sendText(env, chatId, text, extra), rest);
  }
  return sendText(env, chatId, text, extra);
}

async function sendText(env, chatId, text, extra = {}) {
  const m = await tg(env, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
  // Keep the bot's side of each user's conversation (with its buttons) for context and debugging.
  await logOut(env, chatId, text, (extra.reply_markup?.inline_keyboard || []).flat().map((b) => b.text));
  return m;
}

export const typing = (env, chatId) => tg(env, 'sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});

// Telegram shows "typing…" for 5 s. Run fn while keeping it on, for slow steps (letters, translations, parsing).
export async function whileTyping(env, chatId, fn) {
  typing(env, chatId);
  const timer = setInterval(() => typing(env, chatId), 4500);
  try { return await fn(); } finally { clearInterval(timer); }
}

// Inline keyboard: rows of [label, callback_data]; a value starting with http(s):// makes a link button.
// Colours (apps from February 2026; older apps draw the same buttons plain): green = go ahead, red = cancel, set here
// by what the button does (the start of its callback data). A third item sets it by hand: 'primary' (blue, the
// recommended choice), 'success', 'danger', or '' for none.
const STYLE = { nt: 'success', ap: 'success', bk: 'success', ci: 'success', rd: 'success', ma: 'success', sr: 'primary', cx: 'danger', tx: 'danger', cy: 'danger' };
export const kb = (rows) => ({ reply_markup: { inline_keyboard: rows.map((r) => r.map(([text, data, style]) => {
  if (/^https?:\/\//.test(data)) return { text, url: data };
  const s = style ?? STYLE[String(data).split(':')[0]];
  return { text, callback_data: data, ...(s ? { style: s } : {}) };
})) } });

// Bottom keyboard that stays under the chat: rows of labels.
export const replyKb = (rows) => ({ reply_markup: { keyboard: rows.map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true } });

// Telegram allows 4096 characters per message. Split long text at line breaks; buttons go on the last part.
export async function sendLong(env, chatId, text, extra = {}) {
  const parts = splitText(String(text), 3900);
  if (parts.length === 1) return send(env, chatId, parts[0], extra);
  let last;
  for (let i = 0; i < parts.length; i++) last = await (i === parts.length - 1 ? send : sendText)(env, chatId, parts[i], i === parts.length - 1 ? extra : {});
  return last;
}

// Split at a line break, else a space, never inside an HTML tag or entity (&amp;) or between the two halves of an emoji.
// A block left open at the cut (a quote, bold) is closed there and opened again in the next part.
export function splitText(text, limit) {
  const parts = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit / 2) cut = limit;
    const head = rest.slice(0, cut);
    const lt = head.lastIndexOf('<'), amp = head.lastIndexOf('&');
    if (lt > head.lastIndexOf('>')) cut = lt;
    if (amp > head.lastIndexOf(';') && amp < cut) cut = amp;
    const c = rest.charCodeAt(cut - 1);
    if (c >= 0xd800 && c <= 0xdbff) cut--;
    if (cut <= 0) cut = limit;
    const open = openTags(rest.slice(0, cut));
    parts.push(rest.slice(0, cut).replace(/\s+$/, '') + open.map((t) => `</${t.name}>`).reverse().join(''));
    rest = open.map((t) => t.tag).join('') + rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.trim() || !parts.length) parts.push(rest);
  return parts;
}

// The tags still open at the end of a piece of HTML, outermost first.
function openTags(html) {
  const stack = [];
  for (const m of html.matchAll(/<(\/?)([a-z-]+)(?:\s[^<>]*)?>/g)) {
    if (m[1]) { const i = stack.map((t) => t.name).lastIndexOf(m[2]); if (i >= 0) stack.splice(i); } else stack.push({ name: m[2], tag: m[0] });
  }
  return stack;
}
