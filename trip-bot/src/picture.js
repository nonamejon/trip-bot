// Sends a picture the bot drew (draw.js) with its text as the caption. Returns the sent message, or null when the
// picture could not be made or sent (or pictures are off): the caller then sends the same thing as text, so nobody
// is ever left without an answer because of a picture.

import { tgUpload } from './telegram.js';
import { isUser, logEvent } from './util.js';

export const plainText = (html) => String(html ?? '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
// Telegram allows 1024 characters under a photo.
export const fitsCaption = (html) => plainText(html).length <= 1000;

const KEPT = new Map();

// `logText`: what the chat log keeps when the picture itself carries the content (the plan of a day).
export async function sendPicture(env, chatId, name, makeSvg, caption = '', extra = {}, logText = null) {
  if (env.PICTURES === 'off' || !fitsCaption(caption)) return null;
  let m;
  try {
    const svg = makeSvg();
    if (!svg) return null;
    const toPng = env.toPng || (await import('./png.js')).toPng;
    const png = KEPT.get(svg) || await toPng(svg);
    if (name === 'welcome' && KEPT.size < 4) KEPT.set(svg, png); // the banner is the same every time: drawn once per language
    m = await tgUpload(env, 'sendPhoto', { chat_id: chatId, ...(caption ? { caption, parse_mode: 'HTML' } : {}), ...extra }, 'photo', `${name}.png`, png, 'image/png');
  } catch (e) {
    console.error('picture', name, e);
    await logEvent(env, 'bot', 'picture_failed', null, `${name}: ${String(e?.message || e).slice(0, 300)}`).catch(() => {});
    return null;
  }
  if (env.DB && !env.noChatLog && isUser(env, chatId)) {
    const btns = (extra.reply_markup?.inline_keyboard || []).flat().map((b) => b.text);
    await env.DB.prepare('INSERT INTO chat_log (owner_id, dir, text, ts) VALUES (?, ?, ?, ?)')
      .bind(Number(chatId), 'out', (`[picture: ${name}]\n${plainText(logText ?? caption)}` + (btns.length ? `\n[buttons: ${btns.join(' | ')}]` : '')).slice(0, 2000), Date.now()).run().catch(() => {});
  }
  return m;
}
