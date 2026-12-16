// Cloudflare Worker entry point.
//   POST /telegram         Telegram webhook (checked with WEBHOOK_SECRET)
//   GET  /setup?key=...    one-time: points the Telegram webhook at this Worker and sets the command list
//   GET  /cal/<user id>/<token>.ics  a user's calendar, for subscribing from a phone (link comes from the bot)
//   cron (every minute)    mock agent replies, trip checks, secretary reminders and the morning brief, saving sent files,
//                          the daily self-check (health.js)

import { run, all, esc, strings, isUser, loadMembers, dshort, logChat, logEvent } from './util.js';
import { COMMANDS, STRANGER, AL, O, ABOUT } from './i18n.js';
import { fetchFares, buildOptions } from './aviasales.js';
import { tg, send } from './telegram.js';
import { handleOwnerMessage, handleCallback, handleAgentMessage, runChecks, reportError, notifyStranger, acceptInvite } from './flow.js';
import { runJobs } from './mock.js';
import { agentMode } from './agent.js';
import { calendarFeed, secretaryChecks } from './secretary.js';
import { keepUpdate, keepFiles, ensureWebhook, UPDATES } from './archive.js';
import { dailyHealth } from './health.js';

let hookChecked = false; // once per Worker instance: does Telegram send every kind of update the bot keeps?

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (req.method === 'POST' && url.pathname === '/telegram') {
      if (!env.WEBHOOK_SECRET || req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      const update = await req.json();
      // Work on the update while Telegram waits, up to 25 s; if it takes longer, answer Telegram and finish in the
      // background (waitUntil gives about 30 s more). Slow Gemini steps get ~55 s in total this way.
      // A retried delivery of the same update is ignored (updates table).
      // Never silent: if handling fails, the owner gets an apology at once; if it is cut off (time limit), the cron
      // watchdog (flow.runChecks) notices the unfinished update and apologizes.
      const work = handleUpdate(env, update)
        .then(() => true, async (e) => {
          if (e.duplicate) return false; // a repeated delivery of an update already being handled
          if (e.stale) return true; // a double tap or an outdated button: the first one already answered
          await reportError(env, e, 'update ' + update.update_id);
          await apologize(env, update);
          return true;
        })
        .then((mine) => mine && run(env, 'UPDATE updates SET done_at = ? WHERE update_id = ?', Date.now(), update.update_id).catch(() => {}));
      ctx.waitUntil(work);
      await Promise.race([work, new Promise((res) => setTimeout(res, 25000))]);
      return new Response('ok');
    }

    // Maintainer check of the flight search against the live Aviasales data (read-only: nothing is saved or sent).
    // /check/search?key=<WEBHOOK_SECRET>&to=SHA&date_from=2026-11-20[&date_to=...][&travelers=2][&window_from=...&window_to=...]
    if (url.pathname === '/check/search') {
      if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const q = Object.fromEntries(url.searchParams);
      const lang = q.lang === 'ru' ? 'ru' : 'uz';
      const f = { origin_iata: q.from || 'TAS', destination_iata: q.to, date_from: q.date_from, date_to: q.date_to, one_way: q.one_way === '1',
        travelers: Number(q.travelers) || 1, window_from: q.window_from, window_to: q.window_to, date_flex: q.window_from ? 'flex' : undefined, flight_pref: q.pref };
      const fares = await fetchFares(env, f);
      const res = buildOptions(env, f, fares, { L: O[lang], lang, dshort });
      return Response.json({ fares: fares.length, note: res.note, recommended: res.recommended, why: res.why,
        options: res.offers.map((o) => ({ airline: o.airline, stops: o.stops, out: o.outbound, back: o.return, price: o.total_price, stay: `${o.checkin} → ${o.checkout}${o.stay_assumed ? " (1 night assumed)" : ""}`, link: o.flight_link })),
        raw: fares.slice(0, 12).map((x) => `${x.flight_number} ${x.depart}${x.depart_offset || ''} back ${x.back || '-'} | ${x.transfers} stops | $${x.price}`) });
    }

    if (url.pathname === '/setup') {
      if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const hook = await tg(env, 'setWebhook', {
        url: `${url.origin}/telegram`, secret_token: env.WEBHOOK_SECRET,
        allowed_updates: UPDATES, drop_pending_updates: true,
      });
      // Default menu in Uzbek, Russian for Russian-language Telegram apps; after /uz or /ru each chat gets its own.
      await tg(env, 'setMyCommands', { commands: COMMANDS.uz });
      await tg(env, 'setMyCommands', { commands: COMMANDS.ru, language_code: 'ru' });
      // The bot's page: what an empty chat shows and the line under its name. (The picture is assets/avatar.jpg, set once
      // with setMyProfilePhoto; see README.)
      for (const [lang, code] of [['uz', ''], ['ru', 'ru']]) {
        await tg(env, 'setMyDescription', { description: ABOUT[lang].description, language_code: code });
        await tg(env, 'setMyShortDescription', { short_description: ABOUT[lang].short_description, language_code: code });
      }
      const me = await tg(env, 'getMe');
      return Response.json({ webhook_set: hook, bot: '@' + me.username, agent_mode: agentMode(env) });
    }

    // /cal/<user id>/<token>.ics; the older /cal/<token>.ics is the owner's
    const cal = url.pathname.match(/^\/cal\/(?:(\d+)\/)?([0-9a-f]{32})\.ics$/);
    if (cal && req.method === 'GET') {
      await loadMembers(env);
      const ics = await calendarFeed(env, cal[1] || env.OWNER_ID, cal[2]);
      if (!ics) return new Response('not found', { status: 404 });
      return new Response(ics, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' } });
    }

    return new Response('Trip bot is running.');
  },

  // The runtime waits for the promise this returns (up to 15 minutes), so the cron awaits everything itself rather
  // than leaving long jobs (searches take 1-2 minutes) to ctx.waitUntil().
  async scheduled(event, env, ctx) {
    await (async () => {
      await loadMembers(env);
      // Quick, time-critical checks first; the searches (30-90 s each) last, so they never delay a reminder.
      try { await secretaryChecks(env); } catch (e) { await reportError(env, e, 'cron secretary'); }
      try { await runChecks(env); } catch (e) { await reportError(env, e, 'cron checks'); }
      try { const problem = await keepFiles(env); if (problem) await reportError(env, new Error(problem), 'archive'); } catch (e) { await reportError(env, e, 'cron archive'); }
      if (!hookChecked) {
        hookChecked = true;
        try { const changed = await ensureWebhook(env, tg); if (changed) { console.log(changed); await logEvent(env, 'system', 'webhook', null, changed); } } catch (e) { await reportError(env, e, 'cron webhook'); }
      }
      try { await dailyHealth(env, reportError); } catch (e) { await reportError(env, e, 'cron health'); }
      try { await runJobs(env); } catch (e) { await reportError(env, e, 'cron jobs'); }
    })();
  },
};

async function handleUpdate(env, update) {
  await loadMembers(env);
  // Telegram may deliver the same update twice; handle each one once.
  const chat = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
  const ownerChat = isUser(env, chat) ? chat : null; // users' chats are watched by the watchdog
  const ins = await run(env, 'INSERT OR IGNORE INTO updates (update_id, ts, chat_id) VALUES (?, ?, ?)', update.update_id, Date.now(), ownerChat);
  if (!ins.meta?.changes) throw Object.assign(new Error('duplicate'), { duplicate: true });
  // Everything sent to the bot is kept as it arrived (archive.js); a failure here never stops the reply.
  try { await keepUpdate(env, update); } catch (e) { await reportError(env, e, 'archive'); }

  if (update.callback_query) return handleCallback(env, update.callback_query);
  if (update.edited_message) return editedMessage(env, update.edited_message);

  const msg = update.message;
  if (!msg || !msg.from || msg.from.is_bot) return;

  if (msg.chat.type === 'private') {
    if (!isUser(env, msg.from.id)) {
      if (await acceptInvite(env, msg.from)) return handleOwnerMessage(env, msg); // invited: now a user (first screen: language)
      await send(env, msg.chat.id, STRANGER(esc(msg.from.id)));
      return notifyStranger(env, msg.from); // the owner can give access with one tap
    }
    return handleOwnerMessage(env, msg);
  }

  if (agentMode(env) === 'group' && String(msg.chat.id) === String(env.AGENT_CHAT_ID)) return handleAgentMessage(env, msg);

  if (msg.text?.startsWith('/chatid')) return send(env, msg.chat.id, AL(env).chatId(esc(msg.chat.id)));
}

// He edited a message the bot has already answered. The new text is kept (archive) but not acted on a second time
// (that could add an event twice); he is told once per message to send the correction as a new message.
// Telegram also sends "edited" for changes the bot cannot see (a link preview, a reaction), so the note goes out
// only when the archive holds the earlier text and it really differs.
async function editedMessage(env, msg) {
  if (msg.chat?.type !== 'private' || !msg.from || !isUser(env, msg.from.id)) return;
  const text = msg.text ?? msg.caption;
  if (text == null || /^\/passport/i.test(text.trim())) return; // e.g. a live location moving; never the passport text
  const rows = await all(env, 'SELECT text FROM inbox WHERE chat_id = ? AND message_id = ? ORDER BY id', msg.chat.id, msg.message_id).catch(() => []);
  if (rows.length < 2) return; // the first version is not in the archive: nothing to compare with
  const first = rows[0].text, before = rows[rows.length - 2].text;
  if (before === text) return; // nothing he wrote has changed
  await logChat(env, msg.from.id, 'in', `[edited an earlier message to] ${text}`);
  if (rows.slice(1, -1).some((r) => r.text !== first)) return; // already told about this message
  const { L } = await strings(env, msg.from.id);
  await send(env, msg.chat.id, L.editedNote, { reply_to_message_id: msg.message_id, allow_sending_without_reply: true });
}

// Tell the owner something went wrong with his message (instead of silence).
async function apologize(env, update) {
  const chat = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
  if (!isUser(env, chat)) return;
  try { const { L } = await strings(env, chat); await send(env, chat, L.sorryError); } catch { /* nothing else to do */ }
}
