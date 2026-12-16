// Everything people send the bot is kept, in any format:
//   inbox        one row per incoming message or button tap, with the whole Telegram message as JSON (raw)
//   inbox_files  the bytes of every file (photo, voice note, video, document, sticker ...), in 1 MB pieces
// The webhook only writes the row (fast). The cron (every minute) downloads the files, so a slow reply or a time
// limit never loses one. The maintainer reads it with /inbox, /files and /file_<n> (flow.js).
// The Worker creates these two tables itself the first time they are missing.

import { run, one, all, claim, isUser, DAY } from './util.js';
import { download } from './telegram.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, from_id INTEGER, chat_id INTEGER, message_id INTEGER,
    kind TEXT NOT NULL, text TEXT, file_id TEXT, file_name TEXT, mime TEXT, size INTEGER,
    saved INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, raw TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS inbox_from ON inbox (from_id, id)',
  'CREATE TABLE IF NOT EXISTS inbox_files (inbox_id INTEGER NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (inbox_id, seq))',
  // The cron asks every minute for files still to save: this keeps that question from reading the whole inbox.
  'CREATE INDEX IF NOT EXISTS inbox_pending ON inbox (id) WHERE saved = 0 AND file_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS inbox_message ON inbox (chat_id, message_id)',
];
export const ensureArchive = async (env) => { for (const sql of SCHEMA) await run(env, sql); };

// inbox.saved: what happened to the file's bytes.
export const SAVED = { pending: 0, yes: 1, tooBig: 2, failed: 3, full: 4, skipped: 5 };
const TG_LIMIT = 20 * 1024 * 1024; // bots can download files up to 20 MB; bigger ones stay on Telegram (file_id)
const PIECE = 1000000; // D1 rows hold up to 2 MB
const capBytes = (env) => (Number(env.ARCHIVE_MAX_MB) || 300) * 1024 * 1024;

// What kind of message it is, and its file if it has one.
export function describe(msg) {
  const f = (kind, o, extra = {}) => ({ kind, file_id: o.file_id, size: o.file_size ?? null, mime: o.mime_type || extra.mime || null, name: o.file_name || extra.name || null });
  if (msg.photo?.length) return f('photo', msg.photo[msg.photo.length - 1], { mime: 'image/jpeg', name: 'photo.jpg' });
  if (msg.voice) return f('voice', msg.voice, { mime: 'audio/ogg', name: 'voice.ogg' });
  if (msg.audio) return f('audio', msg.audio);
  if (msg.video_note) return f('video_note', msg.video_note, { mime: 'video/mp4', name: 'video_note.mp4' });
  if (msg.animation) return f('animation', msg.animation); // also carries msg.document
  if (msg.video) return f('video', msg.video, { mime: 'video/mp4', name: 'video.mp4' });
  if (msg.document) return f('document', msg.document);
  if (msg.sticker) return f('sticker', msg.sticker, { name: msg.sticker.is_animated ? 'sticker.tgs' : msg.sticker.is_video ? 'sticker.webm' : 'sticker.webp' });
  for (const kind of ['contact', 'location', 'venue', 'poll', 'dice']) if (msg[kind]) return { kind };
  return { kind: msg.text != null ? 'text' : 'other' };
}

// The kinds of update the bot asks Telegram for (setWebhook). Edits and reactions are only kept, never answered as new messages.
export const UPDATES = ['message', 'edited_message', 'callback_query', 'message_reaction'];

// Telegram sends only the update kinds named when the webhook was set. If the list is older than UPDATES, set the
// webhook again with the same address and secret (nothing else changes; waiting updates are kept).
export async function ensureWebhook(env, tg) {
  const info = await tg(env, 'getWebhookInfo');
  if (!info?.url || !env.WEBHOOK_SECRET) return null;
  const have = info.allowed_updates || [];
  if (UPDATES.every((u) => have.includes(u))) return null;
  await tg(env, 'setWebhook', { url: info.url, secret_token: env.WEBHOOK_SECRET, allowed_updates: UPDATES });
  return `webhook now receives: ${UPDATES.join(', ')} (was: ${have.join(', ') || 'default'})`;
}

// A copy of a message that is safe to keep. Passport data is never stored in plain: a /passport message (typed, or as
// the caption of a photo) keeps only who sent it and when, without its text, caption or file. The message it replies
// to is kept by its id only, never its text (that text could be a /passport message, or passports handed to the agent).
const isPassport = (m) => /^\/passport(@\w+)?(\s|$)/i.test(String(m?.text ?? m?.caption ?? '').trim());
function safe(msg) {
  let m = msg;
  if (isPassport(m)) m = { message_id: m.message_id, from: m.from, chat: m.chat, date: m.date, ...(m.edit_date ? { edit_date: m.edit_date } : {}), text: '/passport (hidden)' };
  if (m.reply_to_message) {
    const r = m.reply_to_message;
    m = { ...m, reply_to_message: { message_id: r.message_id, date: r.date, from: r.from && { id: r.from.id, is_bot: r.from.is_bot } } };
    if (isPassport(r) || m.chat?.type !== 'private') delete m.quote; // a quote is a piece of that message's text
  }
  return m;
}

// Keeps one incoming update. Never the /passport text (that is stored encrypted, by /passport only).
export async function keepUpdate(env, update) {
  let row;
  if (update.message) {
    const msg = safe(update.message);
    const d = describe(msg);
    row = [Date.now(), msg.from?.id ?? null, msg.chat?.id ?? null, msg.message_id ?? null, d.kind, msg.text ?? msg.caption ?? null,
      d.file_id || null, d.name || null, d.mime || null, d.size ?? null, JSON.stringify(msg)];
  } else if (update.edited_message) { // he changed a message he had sent: the new version is kept next to the first
    const msg = safe(update.edited_message);
    const d = describe(msg);
    // The file is kept again only if he replaced it (a new caption on the same photo needs no second copy).
    const fresh = d.file_id && !(await one(env, 'SELECT 1 x FROM inbox WHERE file_id = ? LIMIT 1', d.file_id).catch(() => null));
    row = [Date.now(), msg.from?.id ?? null, msg.chat?.id ?? null, msg.message_id ?? null, 'edit', msg.text ?? msg.caption ?? (d.kind === 'text' ? null : `[${d.kind}]`),
      fresh ? d.file_id : null, fresh ? d.name || null : null, fresh ? d.mime || null : null, fresh ? d.size ?? null : null, JSON.stringify(msg)];
  } else if (update.message_reaction) { // an emoji he put on a message
    const mr = update.message_reaction;
    const show = (list) => (list || []).map((x) => x.emoji || x.type || '?').join(' ');
    row = [Date.now(), mr.user?.id ?? null, mr.chat?.id ?? null, mr.message_id ?? null, 'reaction', show(mr.new_reaction) || `(removed ${show(mr.old_reaction)})`,
      null, null, null, null, JSON.stringify(mr)];
  } else if (update.callback_query) {
    const cq = update.callback_query;
    const label = (cq.message?.reply_markup?.inline_keyboard || []).flat().find((b) => b.callback_data === cq.data)?.text;
    row = [Date.now(), cq.from?.id ?? null, cq.message?.chat?.id ?? null, cq.message?.message_id ?? null, 'button', label ? `${label} (${cq.data})` : cq.data || null,
      null, null, null, null, JSON.stringify({ id: cq.id, from: cq.from, data: cq.data, message: { message_id: cq.message?.message_id, chat: cq.message?.chat } })];
  } else return;
  const sql = 'INSERT INTO inbox (ts, from_id, chat_id, message_id, kind, text, file_id, file_name, mime, size, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
  try { await run(env, sql, ...row); }
  catch (e) {
    if (!/no such table/i.test(String(e?.message))) throw e;
    await ensureArchive(env);
    await run(env, sql, ...row);
  }
}

// Cron: download the files that are not saved yet and keep their bytes. One run takes up to 12 files, 20 seconds
// and about 30 database and network calls (a Worker has a limit per run); the rest wait for the next minute.
// Returns a problem to tell the maintainer about, or null.
export async function keepFiles(env) {
  let rows;
  try { rows = await all(env, 'SELECT id, from_id, file_id, size, tries FROM inbox WHERE saved = 0 AND file_id IS NOT NULL ORDER BY id LIMIT 12'); }
  catch (e) { if (/no such table/i.test(String(e?.message))) return null; throw e; }
  let problem = null, calls = 1;
  const started = Date.now();
  for (const r of rows) {
    const need = 7 + Math.ceil((r.size || 0) / PIECE);
    if (Date.now() - started > 20000 || (calls > 1 && calls + need > 30)) break; // the rest next minute
    calls += need;
    const mark = (saved, size = null) => run(env, 'UPDATE inbox SET saved = ?, size = COALESCE(?, size) WHERE id = ?', saved, size, r.id);
    // A file whose saving was cut off five times (the run was stopped, not an error) is given up, so it cannot hold up the cron.
    if (r.tries >= 5) { await mark(SAVED.failed); problem = `file #${r.id} could not be saved after 5 tries (the run was cut off each time)`; continue; }
    // Claimed first, so overlapping cron runs do not download the same file twice.
    if (!(await claim(env, 'UPDATE inbox SET tries = tries + 1 WHERE id = ? AND saved = 0 AND tries = ?', r.id, r.tries))) continue;
    if (!isUser(env, r.from_id)) { await mark(SAVED.skipped); continue; } // people without access: the message is kept, not their files
    if (r.size > TG_LIMIT) { await mark(SAVED.tooBig); continue; }
    try {
      const used = (await one(env, 'SELECT COALESCE(SUM(size), 0) s FROM inbox WHERE saved = 1')).s;
      if (used + (r.size || 0) > capBytes(env)) {
        const first = !(await one(env, 'SELECT id FROM inbox WHERE saved = ? AND ts > ?', SAVED.full, Date.now() - DAY));
        await mark(SAVED.full);
        if (first) problem = `the file archive is full (${Math.round(used / 1048576)} MB); new files are kept only on Telegram (file_id). Raise ARCHIVE_MAX_MB or clear inbox_files.`;
        continue;
      }
      const bytes = await download(env, r.file_id);
      for (let i = 0, seq = 0; i < bytes.length || seq === 0; i += PIECE, seq++) {
        await run(env, 'INSERT OR REPLACE INTO inbox_files (inbox_id, seq, data) VALUES (?, ?, ?)', r.id, seq, bytes.slice(i, i + PIECE));
      }
      await mark(SAVED.yes, bytes.length);
    } catch (e) {
      if (/file is too big/i.test(String(e?.message))) { await mark(SAVED.tooBig); continue; }
      if (r.tries + 1 >= 5) { await mark(SAVED.failed); problem = `file #${r.id} could not be saved after 5 tries: ${e.message}`; }
    }
  }
  return problem;
}

// The saved bytes of one file, or null.
// Read one piece at a time, so a 20 MB file never sits in memory twice.
export async function fileBytes(env, inboxId) {
  const parts = await all(env, 'SELECT seq, LENGTH(data) n FROM inbox_files WHERE inbox_id = ? ORDER BY seq', inboxId);
  if (!parts.length) return null;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.n, 0));
  let at = 0;
  for (const p of parts) {
    const b = new Uint8Array((await one(env, 'SELECT data FROM inbox_files WHERE inbox_id = ? AND seq = ?', inboxId, p.seq)).data);
    out.set(b, at);
    at += b.length;
  }
  return out;
}
