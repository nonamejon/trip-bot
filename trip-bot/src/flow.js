// The trip flow: owner messages, button presses, agent replies, and scheduled checks.
//
//  collecting -> draft -> sent -> offers -> chosen -> booked -> done
//                 (owner approves) (agent answers) (owner picks) (agent uploads)
//  Any open state can go to cancelled.
//
// Text: the owner sees his chosen language (O[lang], /uz or /ru); the agent sees AGENT_LANG (AL(env)).
// Admin output and error alerts are English.

import {
  MIN, HOUR, DAY, one, all, run, claim, StaleTrip, sendOrRelease, logEvent, getTrip, activeTrip, createTrip, saveTrip, setStatus, WITH_AGENT, OPEN, code,
  fmtLocal, hmLocal, dshort, drange, localToUtc, zonedToUtc, localISODate, addDaysISO, nights, esc, money, refundWord, b64, encrypt, decrypt,
  getLang, setLang, setLook, strings, getMode, setMode, clearMode, logChat, recentChat, adminIds, isUser, loadMembers,
} from './util.js';
import { tg, tgUpload, send, sendRich, sendLong, typing, whileTyping, kb, replyKb, download } from './telegram.js';
import * as R from './rich.js';
import { parseRequest, parseOffers, transcribe, routeMessage, parseWhen, parseTicket } from './gemini.js';
import { toAgent, openAgentThread, mirror, isMock, isSearch } from './agent.js';
import { queueSearch, bookingComUrl, safeUrl } from './search.js';
import { aviasalesUrl } from './aviasales.js';
import { tripIcs } from './files.js';
import { officeKind, officeText } from './office.js';
import { fileBytes, SAVED } from './archive.js';
import { healthCheck } from './health.js';
import { sendPicture } from './picture.js';
import { optionsSvg, welcomeSvg, tripSvg, bannerSvg, drawable, legible } from './draw.js';
import { O, AL, agentLang, PICK_TEXT, PICK_BUTTONS, COMMANDS, KB_TRIPS, KB_SEC } from './i18n.js';
import { secMenu, importEvents, addEvent, changeEvent, eventsForRouter, addReminder, showAgenda, listReminders, doTranslate, doLetter, doRevise, handleSecCallback } from './secretary.js';

// Only "where" and "roughly when" block a request; the rest is asked as optional and he can send without it.
// Baggage is never asked: the agent states the allowance of each fare.
// A country ("Xitoy") is not enough to search flights: the city is asked, with buttons for the main ones.
const hardMissing = (f) => [!f.destination && 'destination', f.destination && f.destination_kind === 'country' && 'city',
  f.destination && f.destination_unknown && 'place', !f.date_from && !f.date_flex && 'date_from'].filter(Boolean);
// The question for each missing item; an unknown place names what he wrote.
const askLabel = (L, f, k) => (k === 'place' ? L.unknownPlace(esc(f.destination)) : L.field[k]);
const softMissing = (f) => [!f.travelers && 'travelers', f.date_from && !f.date_to && !f.one_way && !f.date_flex && 'date_to'].filter(Boolean);
const FIELD_KEYS = ['origin', 'destination', 'destination_kind', 'destination_unknown', 'city_options', 'date_from', 'date_to', 'one_way', 'date_flex', 'window_from', 'window_to', 'origin_iata', 'destination_iata', 'travelers', 'traveler_names', 'flight_pref', 'baggage', 'hotel', 'budget', 'notes'];
// "12-noyabr – 15-noyabr (3 kecha)", "15-noyabr (bir tomonga)", plus the flexibility if any
const datesLine = (S, f, lang, Q = '?') => {
  if (f.date_flex && !f.date_from) return `${f.date_flex} (${S.flexible})`; // no invented exact date
  return (f.one_way
    ? `${f.date_from ? dshort(f.date_from, lang) : Q} (${S.oneWay})`
    : `${f.date_from ? dshort(f.date_from, lang) : Q} – ${f.date_to ? dshort(f.date_to, lang) : Q}${nights(f.date_from, f.date_to) != null ? ` (${S.nights(nights(f.date_from, f.date_to))})` : ''}`)
    + (f.date_flex ? ` · ${S.flexible}: ${f.date_flex}` : '');
};
// The same for a rich message, short enough for one line on a phone: "13–19-dekabr (6 kecha)".
const datesShort = (S, f, lang, Q = '?', withNights = true) => (f.date_from && f.date_to && !f.one_way && !f.date_flex
  ? drange(f.date_from, f.date_to, lang) + (withNights && nights(f.date_from, f.date_to) != null ? ` (${S.nights(nights(f.date_from, f.date_to))})` : '')
  : datesLine(S, f, lang, Q));
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
// A date written in the message: 2027-02-04, 04.02, 4-fevral, 4 февраля.
const DATED = /\d{4}-\d{2}-\d{2}|\b\d{1,2}[./]\d{1,2}\b|\b\d{1,2}\s*[-–]?\s*(yanv|fevr|mart|apr|may|iyun|iyul|avg|sent|okt|noy|dek|янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)/i;
const isTime = (s) => /^\d{2}:\d{2}$/.test(s || '');
const MAX_MEDIA = 15 * 1024 * 1024;

const isOwner = isUser; // every user (owner or admin) has their own assistant
// ADMIN_ID may list several people, comma-separated.
export { adminIds };
// Maintenance commands and error alerts are the owner's (the maintainer); admins only use the assistant.
const isMaintainer = (env, id) => String(id) === String(env.OWNER_ID);

// Who gets error alerts: ALERT_ID (comma-separated), or every admin if it is not set.
const alertIds = (env) => (env.ALERT_ID ? String(env.ALERT_ID).split(',').map((s) => s.trim()).filter(Boolean) : [String(env.OWNER_ID || '')].filter(Boolean));

// Passing glitches: a D1 network blip, Gemini busy or slow. The cron retries next minute and the owner already got
// a polite "try again", so these are only logged; an alert goes out if they keep happening (3+ in 15 min, once an hour).
const TRANSIENT = /network connection lost|connection (reset|closed)|D1_ERROR.*(overloaded|internal|timeout|reset)|timed out|HTTP (429|5\d\d)|fetch failed|too many requests|location is not supported/i;
// "User location is not supported": a cron run landed on a Cloudflare machine in a region Gemini refuses; the next
// minute runs elsewhere, so it is retried like any passing glitch.

export async function reportError(env, e, where) {
  const msg = String(e?.message || e);
  if (e?.stale) { await logEvent(env, 'bot', 'stale', null, `${where}: ${msg}`).catch(() => {}); return; } // a double tap or an outdated result
  console.error(where, e);
  try {
    // The Gemini account has no credit left: every message would fail the same way, so one clear alert an hour.
    if (/HTTP 402|credits are depleted/i.test(msg)) {
      const told = await one(env, `SELECT 1 FROM events WHERE action = 'error_billing' AND ts > ?`, Date.now() - 60 * MIN);
      await logEvent(env, 'bot', told ? 'error' : 'error_billing', null, `${where}: ${msg.slice(0, 300)}`);
      if (!told) for (const a of alertIds(env)) await send(env, a, '<b>Gemini credit has run out.</b> The bot cannot read messages, voice notes or files until it is topped up: https://aistudio.google.com/billing\nButtons, reminders and flight searches from fares still work.').catch(() => {});
      return;
    }
    const transient = TRANSIENT.test(msg);
    await logEvent(env, 'bot', transient ? 'error_transient' : 'error', null, `${where}: ${msg}`);
    if (transient) {
      const now = Date.now();
      const recent = (await one(env, `SELECT COUNT(*) c FROM events WHERE action = 'error_transient' AND ts > ?`, now - 15 * MIN)).c;
      const alerted = await one(env, `SELECT 1 FROM events WHERE action = 'error_alert' AND ts > ?`, now - 60 * MIN);
      if (recent < 3 || alerted) return;
      await logEvent(env, 'bot', 'error_alert');
      for (const a of alertIds(env)) await send(env, a, `<b>Bot warning</b>: ${recent} passing errors in 15 min (Gemini or D1 unstable). Latest, in ${esc(where)}:\n<code>${esc(msg).slice(0, 700)}</code>`).catch(() => {});
      return;
    }
    for (const a of alertIds(env)) await send(env, a, `<b>Bot error</b> in ${esc(where)}:\n<code>${esc(msg).slice(0, 900)}</code>`).catch(() => {});
  } catch { /* nothing else to do */ }
}

// ======================= text blocks =======================

// The request as the agent sees it (plain text, agent's language).
export function templateText(env, t) {
  const A = AL(env), al = agentLang(env), f = t.fields, n = nights(f.date_from, f.date_to);
  return [
    `${A.request} #${t.code}`,
    `${A.route}: ${f.origin || A.origin} → ${f.destination}`,
    `${A.dates}: ${datesLine(A, f, al)}`,
    `${A.travelers}: ${f.travelers || A.notSet}${f.traveler_names ? ` (${f.traveler_names})` : ''}`,
    `${A.flight}: ${f.flight_pref || A.noPref}`,
    `${A.baggage}: ${f.baggage || A.baggageAsk}`,
    `${A.hotel}: ${f.hotel || A.noPref}`,
    `${A.budget}: ${f.budget || A.notSet}`,
    f.notes ? `${A.notes}: ${f.notes}` : null,
    f.date_flex ? A.flexAsk : null,
    A.ask,
  ].filter(Boolean).join('\n');
}

// A block of lines drawn as a card (Telegram's quote block: tinted, with a coloured edge). Works in every app.
const card = (lines) => `<blockquote>${lines.filter((x) => x != null && x !== '').join('\n')}</blockquote>`;

// The request card. Missing required items show ❓ (the bot asks for them under the card).
function draftText(L, lang, t) {
  const f = t.fields, Q = '❓';
  return [
    `<b>${L.checkTitle}</b> · ${t.code}`,
    card([
      `📍 ${L.route}: ${esc(f.origin || L.origin)} → ${f.destination ? esc(f.destination) : Q}`,
      `📅 ${L.dates}: ${esc(datesLine(L, f, lang, f.date_flex ? '—' : Q))}`,
      `👤 ${L.travelers}: ${f.travelers ? esc(f.travelers) : Q}${f.traveler_names ? ` (${esc(f.traveler_names)})` : ''}`,
      `✈️ ${L.flight}: ${esc(f.flight_pref || L.noPref)}`,
      `🧳 ${L.baggage}: ${f.baggage ? esc(f.baggage) : L.baggageByFare}`,
      `🏨 ${L.hotel}: ${esc(f.hotel || L.noPref)}`,
      `💰 ${L.budget}: ${esc(f.budget || L.notSet)}`,
      f.notes ? `📝 ${L.notes}: ${esc(f.notes)}` : null,
    ]),
    L.passportNote ? `<i>${L.passportNote}</i>` : null,
  ].filter((x) => x !== null).join('\n');
}

// The title of one option: "⭐ 2-variant · 161 USD" in bold, then "tavsiya etiladi" when it is the recommended one.
const optionHead = (L, lang, o, best, extra = '') => `<b>${best ? '⭐ ' : ''}${esc(o.label)} · ${esc(money(o, lang))}</b>${extra}${best ? ` · <u>${L.recommended}</u>` : ''}`;

function compareText(env, L, lang, t) {
  const out = [`<b>${L.nOptions(t.offers.length)} · ${esc(t.fields.destination)}</b> · ${t.code}`];
  if (t.fields.offers_note) out.push('', `ℹ️ <i>${esc(t.fields.offers_note)}</i>`);
  if (t.offers.some((o) => o.src === 'aviasales')) return compareRealText(env, L, lang, t, out);
  t.offers.forEach((o, i) => {
    out.push(card([optionHead(L, lang, o, i === t.recommended, priceSplit(L, o)),
      `✈️ ${L.flight}: ${esc([o.airline, o.outbound, o.stops].filter(Boolean).join(' · ') || L.notStated)}`,
      o.return ? `🛬 ${L.back}: ${esc(o.return)}` : null,
      `🏨 ${L.hotel}: ${esc([o.hotel, o.distance].filter(Boolean).join(' · ') || L.notStated)}`,
      o.baggage ? `🧳 ${L.baggage}: ${esc(o.baggage)}` : null,
      `↩️ ${L.cancellation}: ${esc(refundWord(o.refund, lang))}${o.refund_note ? ` (${esc(o.refund_note)})` : ''}`,
      linksLine(env, L, t, o)]));
  });
  if (t.recommended != null && t.reason && t.offers[t.recommended]) out.push(`<i>${L.why(esc(t.offers[t.recommended].label))}: ${esc(t.reason)}</i>`);
  if (t.offers.some((o) => o.flight_link || o.date_out)) out.push('', `<i>${t.fields.price_source === 'aviasales' ? L.pricesAviasales : L.pricesApprox}</i>`);
  return out.filter((x) => x !== null).join('\n');
}

// Options built from Aviasales data: each line is real data (date, time, stops, price); hotels are a separate,
// clearly approximate list for the stay dates of the recommended option.
function compareRealText(env, L, lang, t, out) {
  const f = t.fields, n = Number(f.travelers) || 1;
  t.offers.forEach((o, i) => {
    out.push(card([optionHead(L, lang, o, i === t.recommended, n > 1 ? ` (${L.forPeople(n)})` : ''),
      `✈️ ${esc([o.airline, o.stops].filter(Boolean).join(' · '))}`,
      `🛫 ${L.out}: ${esc(o.outbound)}`,
      o.return ? `🛬 ${L.back}: ${esc(o.return)}` : null,
      linksLine(env, L, t, o)]));
  });
  if (t.recommended != null && t.reason && t.offers[t.recommended]) out.push(`<i>${L.why(esc(t.offers[t.recommended].label))}: ${esc(t.reason)}</i>`);
  const h = f.hotels;
  if (h && h.checkin && h.checkout) {
    const span = { date_out: h.checkin, date_back: h.checkout };
    const link = (label, stars) => `<a href="${href(bookingComUrl(f, span, { stars }))}">${label}</a>`;
    out.push('', card([L.hotelsTitle(`${dshort(h.checkin, lang)} – ${dshort(h.checkout, lang)}`, esc(f.area_en || f.destination_en || f.destination || '')),
      `🔗 ${link('5★', 5)} · ${link('4★', 4)} · ${link('3★', 3)} · ${link(L.hotelsAll, null)}`,
      h.assumed ? L.hotelOneNight : null]));
  } else if (f.hotel_hint) out.push('', L.hotelNeedsDates);
  out.push(`<i>${L.pricesAviasales} ${L.fareTerms}</i>`);
  return out.filter((x) => x !== null).join('\n');
}

// The booked trip: a picture of the flights with the reminders under it, else the same as text.
async function sendBooked(env, chat, L, lang, t, lead, tail, markup = {}) {
  const text = lead + (await tripText(env, L, lang, t)) + tail;
  const o = t.offers[t.chosen] || {}, f = t.fields, parts = text.split('</blockquote>');
  const pic = parts.length === 2 && tripPicture(L, t, L.booked, [
    [L.out, o.src === 'aviasales' && o.outbound ? o.outbound : [dshort(f.date_from, lang), o.outbound].filter(Boolean).join(' · ')],
    o.airline ? [L.flight, o.airline] : null,
    o.return || f.date_to ? [L.back, o.return || dshort(f.date_to, lang)] : null,
    o.hotel ? [L.hotel, o.hotel] : null,
    o.total_price != null ? [L.total, money(o, lang)] : null,
  ], { badge: L.statusWord.booked, badgeColor: 'green' });
  // under the picture: the title line and everything after the card (reminders, hints)
  const under = pic && `${lead}${parts[0].split('<blockquote>')[0].trim()}\n${parts[1].trim()}`;
  const html = pic && R.fromText(lead.trim()) + R.h(3, `✅ ${L.booked}`) + R.p(`<b>${esc(f.origin || L.origin)} → ${esc(f.destination || '?')}</b> · ${t.code}`)
    + R.kv(cardRows(L, lang, f, pic.rows)) + R.fromText(parts[1].trim()) + R.buttons(markup);
  return sendRich(env, chat, html, text, async () => (pic && await sendPicture(env, chat, 'booked', () => tripSvg(pic), under, markup, text)) || send(env, chat, text, markup));
}

// "(✈️ 378 + 🏨 85/kecha)": the flight alone matches the Aviasales link; the total also has the hotel.
// When the number of nights is unknown (no return date) the total is the flight alone: "164 USD (✈️ + 🏨 37/kecha)".
const priceSplit = (L, o) => (o.flight_price == null ? ''
  : o.flight_price !== o.total_price ? ` (✈️ ${Math.round(o.flight_price)}${o.hotel_price_night != null ? ` + 🏨 ${Math.round(o.hotel_price_night)}${L.perNight}` : ''})`
  : o.hotel_price_night != null ? ` (✈️ + 🏨 ${Math.round(o.hotel_price_night)}${L.perNight})` : ''); 

// Booking links of an option: Aviasales (that fare, or a search for its dates), the airline's page, the hotel, Booking.com.
// An Aviasales fare link opens that fare for one adult; for 2+ travelers the search link (with the passenger count) is used.
const isAviasales = (u) => { try { return /(^|\.)aviasales\.(uz|ru|com|kz|kg|by|tj)$/.test(new URL(u).hostname); } catch { return false; } };
// Only links that always open: the Aviasales fare (a real link from the API) or an Aviasales search, and a
// Booking.com search for that hotel by name. Airline and hotel page URLs written by Gemini are often made up (404),
// so they are not shown.
function optionLinks(env, L, t, o) {
  if (o.src === 'aviasales') { // Aviasales for exactly this option's dates; Booking.com only when the stay dates are known
    const stay = o.checkin ? { date_out: o.checkin, date_back: o.checkout } : null;
    return [['Aviasales', o.flight_link], ['Booking.com', stay ? bookingComUrl(t.fields, stay) : null]].filter(([, u]) => u);
  }
  const flight = safeUrl(o.flight_link);
  const avia = flight && isAviasales(flight) && (Number(t.fields.travelers) || 1) <= 1 ? flight : aviasalesUrl(env, t.fields, o);
  return [['Aviasales', avia], ['Booking.com', o.hotel ? bookingComUrl(t.fields, o) : null]].filter(([, u]) => u);
}
// A site's home page ("https://www.csair.com", ".../en/") opens nothing useful: only links to a specific page are shown.
// Home-page paths: "/", "/en", "/en-int/", "/uz/ru/", "/index.html", "/home"; tracking-only queries (utm_*) do not count.
function deepLink(u) {
  if (!u) return null;
  try {
    const p = new URL(u);
    if (p.protocol !== 'https:') return null;
    const query = [...p.searchParams.keys()].filter((k) => !/^(utm_|gclid|fbclid|ref$|lang$|locale$)/i.test(k));
    const home = /^\/?(([a-z]{2}([-_][a-z]{2,4})?)\/){0,2}([a-z]{2}([-_][a-z]{2,4})?|index\.html?|home|main)?\/?$/i.test(p.pathname);
    return query.length || !home ? u : null;
  } catch { return null; }
}
const href = (u) => u.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
function linksLine(env, L, t, o) {
  const links = optionLinks(env, L, t, o);
  return links.length ? '🔗 ' + links.map(([name, u]) => `<a href="${href(u)}">${esc(name)}</a>`).join(' · ') : null;
}

async function tripText(env, L, lang, t) {
  const o = t.offers[t.chosen] || {}, f = t.fields;
  const rem = await all(env, 'SELECT * FROM reminders WHERE trip_id = ? ORDER BY due_at', t.id);
  return [
    `<b>${L.booked}: ${esc(f.origin || L.origin)} → ${esc(f.destination || '?')}</b> · ${t.code}`,
    card([
      // Options built from the fares already start with the date ("5-yanvar, 04:20 ..."); do not print it twice.
      `🛫 ${L.out}: ${o.src === 'aviasales' && o.outbound ? '' : dshort(f.date_from, lang) + (o.outbound ? ' · ' : '')}${o.outbound ? esc(o.outbound) : ''}${o.airline ? ' · ' + esc(o.airline) : ''}`,
      o.return || f.date_to ? `🛬 ${L.back}: ${o.return ? esc(o.return) : dshort(f.date_to, lang)}` : null,
      // Search mode: he books the hotel himself and the fare terms are on Aviasales, so nothing is claimed about them.
      o.hotel || !isSearch(env) ? `🏨 ${L.hotel}: ${esc([o.hotel, o.distance].filter(Boolean).join(' · ') || L.seeVoucher)}` : null,
      o.total_price != null || !isSearch(env) ? `💰 ${L.total}: ${esc(money(o, lang))}${o.refund && o.refund !== 'unknown' ? ' · ' + esc(refundWord(o.refund, lang)) : ''}` : null,
    ]),
    rem.length ? `${L.reminders}:\n` + rem.map((r) => `· ${{ checkin: L.remCheckin, leave: L.remLeave, checkin_back: L.remCheckinBack, leave_back: L.remLeaveBack }[r.type] || r.type}: ${fmtLocal(env, r.due_at, lang)}`).join('\n')
      : L.noFlightTime,
  ].join('\n');
}

// Which list of options a button belongs to: after a new search, the old message's buttons must not pick from the new list.
const offersVer = (t) => ((t.offers_at || 0) % 46656).toString(36);

const STEP_ORDER = ['draft', 'sent', 'offers', 'chosen', 'booked', 'done'];
// In search mode a few steps read differently (no agent).
const modeL = (env, L) => (isSearch(env)
  ? { ...L, steps: { ...L.steps, ...L.stepsSearch }, statusWord: { ...L.statusWord, ...L.statusWordSearch }, btnApprove: L.btnApproveSearch, btnApproveShort: L.btnApproveSearch, passportNote: null, ...L.search, ...(env.TRAVELPAYOUTS_TOKEN ? { baggageByFare: L.baggageOnAviasales } : {}) }
  : L);

function statusText(env, L, lang, t) {
  L = modeL(env, L);
  const cur = STEP_ORDER.indexOf(t.status);
  const lines = STEP_ORDER.map((s, i) => (i < cur ? '✓ ' : i === cur ? '› <b>' : '· ') + L.steps[s] + (i === cur ? '</b>' : ''));
  if (t.status === 'collecting') lines.unshift(`› <b>${L.collecting}</b>`);
  if (t.status === 'sent' && t.due_at && !isSearch(env)) lines.push('', L.agentDue(fmtLocal(env, t.due_at, lang)));
  return `<b>${esc(t.fields.destination || L.trip)}</b> · ${t.code}\n\n` + lines.join('\n');
}

// The keyboard that stays at the bottom of the chat: the two sections.
export const mainKb = (L) => replyKb([[L.kbTrips, L.kbSec]]);
const route = (L, t) => `${esc(t.fields.origin || L.origin)} → ${esc(t.fields.destination)}`;

// The welcome: a banner (greeting and the two sections) with a few examples under it; as text if the picture fails.
async function sendWelcome(env, chat, L, first = '') {
  const M = modeL(env, L), lead = first ? `${first}\n\n` : '', P = L.pic;
  const html = P && R.p(first) + R.h(2, P.hello) + R.p(P.intro)
    + R.list(P.tiles.map(([title, a, b], i) => `<b>${i ? '🗂' : '✈️'} ${title}</b> — ${`${a} ${b}`.toLowerCase()}`))
    + R.fromText(M.helpShort) + R.buttons(kb([[[L.kbTrips, 'go:t'], [L.kbSec, 'go:s']]]));
  return sendRich(env, chat, html, lead + M.help, async () => (P && await sendPicture(env, chat, 'welcome', () => welcomeSvg(P), lead + M.helpShort, mainKb(L)))
    || send(env, chat, lead + M.help, mainKb(L)), mainKb(L));
}

// One trip as a picture (draw.js tripSvg): the route on top, then rows of what is known, then the steps. Null when a
// value is in letters the font lacks; the text card is used then.
const BADGE = { collecting: 'amber', draft: 'amber', booked: 'green', done: 'green', cancelled: 'hint' };
function tripPicture(L, t, heading, rows, more = {}) {
  const f = t.fields, from = f.origin || L.origin;
  rows = rows.filter((r) => r && r[1] != null && r[1] !== '').map(([a, b, w]) => [a, String(b), w]);
  if (!L.pic || !drawable(from) || (f.destination && !drawable(f.destination)) || !rows.every((r) => legible(r[1]))) return null;
  return { heading, code: t.code, from, to: f.destination || '', rows, ...more };
}
const stepsOf = (env, L, t) => { const M = modeL(env, L), cur = STEP_ORDER.indexOf(t.status); return STEP_ORDER.map((k, i) => ({ label: M.steps[k], state: i < cur ? 'done' : i === cur ? 'now' : 'next' })); };

// A card's rows for a rich message: the dates in their short form and no "yoʻlda" before the flying time, so a value
// stays on one line (a value that wraps also squeezes the labels' column).
const cardRows = (L, lang, f, rows) => (rows || []).map(([k, v]) => [esc(k), esc(k === L.dates ? datesShort(L, f, lang, '—') : String(v).replace(/(yoʻlda|в пути) /, ''))]);

// Where a trip stands: the route, its dates and the steps as a picture, else the same as text.
const statusPicture = (env, L, lang, t) => tripPicture(L, t, L.pic?.current, [[L.dates, t.fields.date_from || t.fields.date_flex ? datesLine(L, t.fields, lang, '—') : '']],
  { badge: modeL(env, L).statusWord[t.status] || t.status, badgeColor: BADGE[t.status] || 'blue', steps: t.status === 'collecting' ? null : stepsOf(env, L, t) });
async function sendStatus(env, chat, L, lang, t) {
  const text = statusText(env, L, lang, t), pic = statusPicture(env, L, lang, t);
  return sendRich(env, chat, statusRich(env, L, lang, t), text,
    async () => (pic && await sendPicture(env, chat, 'status', () => tripSvg(pic), `<b>${esc(t.fields.destination || L.trip)}</b> · ${t.code}`, {}, text)) || send(env, chat, text));
}
// Where a trip stands, as a rich message: the route, its status and dates, the steps with tick boxes.
function statusRich(env, L, lang, t) {
  const M = modeL(env, L), f = t.fields;
  // What has been reached is ticked (a trip that is booked needs no list). The old steps named states ("waiting for
  // your approval"), so a booked trip showed "Bron qilindi" with an empty box next to the word "bron qilindi".
  const at = STEP_ORDER.indexOf(t.status);
  return R.h(3, `${esc(f.origin || L.origin)} → ${esc(f.destination || '?')}`)
    + R.p([R.mark(esc(M.statusWord[t.status] || t.status)), f.date_from || f.date_flex ? esc(datesShort(L, f, lang, '—', false)) : '', t.code].filter(Boolean).join(' · '))
    + (at >= 0 && at < 4 && L.miles ? R.checklist(L.miles.map((label, i) => ({ label, state: i < at ? 'done' : 'next' }))) : '')
    + (t.status === 'sent' && t.due_at && !isSearch(env) ? R.p(L.agentDue(fmtLocal(env, t.due_at, lang))) : '');
}

// The request card: as a picture with the questions under it, else as text. Missing items show "?".
// The request card as a rich message (exported for the tests).
export function draftRich(L, lang, t, ask, markup = {}) {
  const f = t.fields, flex = !!f.date_flex;
  // A missing item is a marked "?" (text, not the emoji: a cell holding only an emoji was drawn several lines tall on a
  // phone, 2026-12-17). Only what he gave gets a row; the wishes he has not set share one small line under the table.
  const Q = R.mark('?'), q = (v) => esc(v).replace(/❓/g, Q);
  const unset = [!f.flight_pref && L.flight, !f.hotel && L.hotel, !f.budget && L.budget].filter(Boolean).map((x, i) => (i ? x.toLowerCase() : x));
  return R.h(3, L.checkTitle) + R.kv([
    [`📍 ${L.route}`, `${esc(f.origin || L.origin)} → ${f.destination ? esc(f.destination) : Q}`],
    [`📅 ${L.dates}`, q(datesShort(L, f, lang, flex ? '—' : '❓'))],
    [`👤 ${L.travelers}`, f.travelers ? esc(`${f.travelers}${f.traveler_names ? ` (${f.traveler_names})` : ''}`) : Q],
    f.flight_pref ? [`✈️ ${L.flight}`, esc(f.flight_pref)] : null, f.baggage ? [`🧳 ${L.baggage}`, esc(f.baggage)] : null,
    f.hotel ? [`🏨 ${L.hotel}`, esc(f.hotel)] : null, f.budget ? [`💰 ${L.budget}`, esc(f.budget)] : null, f.notes ? [`📝 ${L.notes}`, esc(f.notes)] : null,
  ]) + R.fromText(ask) + R.footer([unset.length ? `${unset.join(', ')}: ${L.notSet}` : '', L.passportNote].filter(Boolean).join('\n')) + R.buttons(markup);
}

function sendDraft(env, chat, L, lang, t, ask, markup = {}) {
  const f = t.fields, flex = !!f.date_flex;
  const pic = tripPicture(L, t, L.checkTitle, [
    [L.dates, datesLine(L, f, lang, flex ? '—' : '?'), !f.date_from && !flex],
    [L.travelers, f.travelers ? `${f.travelers}${f.traveler_names ? ` (${f.traveler_names})` : ''}` : '?', !f.travelers],
    [L.flight, f.flight_pref || L.noPref], [L.baggage, f.baggage || L.baggageByFare], [L.hotel, f.hotel || L.noPref], [L.budget, f.budget || L.notSet], [L.notes, f.notes],
  ]);
  const under = [`<b>${L.checkTitle}</b> · ${t.code}`, ask, L.passportNote ? `<i>${L.passportNote}</i>` : ''].filter(Boolean).join('\n\n');
  const text = draftText(L, lang, t) + (ask ? `\n\n${ask}` : '');
  const html = draftRich(L, lang, t, ask, markup);
  return sendRich(env, chat, html, text, async () => (pic && await sendPicture(env, chat, 'request', () => tripSvg(pic), under, markup, text)) || send(env, chat, text, markup));
}

// ======================= language =======================

const askLanguage = (env, chat) => send(env, chat, PICK_TEXT, kb(PICK_BUTTONS));

async function chooseLanguage(env, uid, chat, lang) {
  await setLang(env, uid, lang);
  await logEvent(env, 'owner', 'language', null, lang);
  // The command menu in this chat follows the chosen language.
  await tg(env, 'setMyCommands', { commands: COMMANDS[lang], scope: { type: 'chat', chat_id: chat } }).catch((e) => reportError(env, e, 'setMyCommands'));
  const L = O[lang];
  return sendWelcome(env, chat, L, L.langSet);
}

// ======================= owner messages =======================

// Audio sent with Attach -> File often has a vendor mime type (audio/x-m4a, audio/x-wav) or none; normalize from the extension.
const EXT_MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' };
function docMime(d) {
  const ext = (d.file_name || '').split('.').pop().toLowerCase();
  const m = (d.mime_type || '').toLowerCase();
  if (m === 'audio/x-m4a' || m === 'audio/m4a') return 'audio/mp4';
  if (m === 'audio/x-wav' || m === 'audio/wave') return 'audio/wav';
  if (m && m !== 'application/octet-stream') return m;
  return EXT_MIME[ext] || m;
}

// What Gemini can open itself. Anything else goes through office.js (Word, Excel, PowerPoint, text) or is refused politely.
const NATIVE = /^(application\/pdf|image\/(jpeg|png|webp|heic|heif)|audio\/|video\/)/;
// The message's file, ready for Gemini: [{ mime, b64 }] or []. L: his strings, for "too large" / "cannot read this type".
async function mediaOf(env, msg, L) {
  let fileId, mime, size, office = null;
  if (msg.voice) ({ file_id: fileId, file_size: size } = msg.voice), (mime = msg.voice.mime_type || 'audio/ogg');
  else if (msg.audio) ({ file_id: fileId, file_size: size } = msg.audio), (mime = msg.audio.mime_type || 'audio/mpeg');
  else if (msg.photo?.length) ({ file_id: fileId, file_size: size } = msg.photo[msg.photo.length - 1]), (mime = 'image/jpeg');
  else if (msg.video_note) ({ file_id: fileId, file_size: size } = msg.video_note), (mime = 'video/mp4');
  else if (msg.video) ({ file_id: fileId, file_size: size } = msg.video), (mime = /^video\//.test(msg.video.mime_type || '') ? msg.video.mime_type : 'video/mp4');
  else if (msg.document && !msg.animation) {
    ({ file_id: fileId, file_size: size } = msg.document);
    mime = docMime(msg.document);
    if (!NATIVE.test(mime)) {
      office = officeKind(mime, msg.document.file_name);
      if (!office) throw Object.assign(new Error('unsupported file'), { userText: L.cantReadFile(esc(msg.document.file_name || '')) });
    }
  }
  if (!fileId) return [];
  if (size && size > MAX_MEDIA) throw Object.assign(new Error('file too large'), { userText: L.tooLarge });
  const bytes = await download(env, fileId);
  if (!office) return [{ mime, b64: b64(bytes) }];
  let text = '';
  try { text = await officeText(bytes, office); } catch (e) { await reportError(env, e, 'officeText ' + (msg.document.file_name || '')); }
  if (!text) throw Object.assign(new Error('empty file'), { userText: L.emptyFile(esc(msg.document.file_name || '')) });
  return [{ mime: 'text/plain', b64: b64(new TextEncoder().encode(text)) }];
}

export async function handleOwnerMessage(env, msg) {
  const uid = msg.from.id, chat = msg.chat.id;
  const text = (msg.text || msg.caption || '').trim();

  if (text.startsWith('/')) return ownerCommand(env, msg, text);

  const lang = await getLang(env, uid);
  if (!lang) return askLanguage(env, chat);
  const L = O[lang];

  // The two sections on the bottom keyboard
  if (KB_TRIPS.has(text)) { await clearMode(env, uid); return tripsMenu(env, uid, chat, L, lang); }
  if (KB_SEC.has(text)) { await clearMode(env, uid); return secMenu(env, uid, chat, L, lang); }

  let media;
  try { media = await whileTyping(env, chat, () => mediaOf(env, msg, L)); } catch (e) { if (e.userText) return send(env, chat, e.userText); throw e; }
  if (!text && !media.length) return send(env, chat, L.canRead);
  const isVoice = media.length > 0 && /^(audio|video)\//.test(media[0].mime);

  // A button asked for this message (translate mode, a letter, a note for the agent, ...)
  // Conversation memory: the recent chat (read before this message is logged), and this message.
  const history = await recentChat(env, uid, 20, msg.from.first_name);
  const kind = msg.voice || msg.audio ? '[voice note]' : msg.video_note ? '[video message]' : msg.video ? '[video]' : msg.photo ? '[photo]' : msg.document ? `[file ${msg.document.file_name || ''}]` : '';
  const logId = await logChat(env, uid, 'in', [kind, text].filter(Boolean).join(' '));

  const mode = await getMode(env, uid);
  if (mode && mode.mode !== 'clarify') return handleMode(env, msg, uid, chat, L, lang, mode, text, media, isVoice);

  // Otherwise Gemini decides what the message is for.
  const t = await activeTrip(env, uid);
  // A request still being filled in, untouched for 2 days, is not continued: a new trip message starts a fresh one.
  const filling = t && ['collecting', 'draft'].includes(t.status) && t.updated_at > Date.now() - 2 * DAY ? t : null;
  let r;
  const events = await eventsForRouter(env, uid); // so he can cancel or move one by name
  try { r = await whileTyping(env, chat, () => routeMessage(env, text, media, { lang, trip: t && { code: t.code, status: t.status, destination: t.fields.destination }, pending: mode?.arg || null, history, name: msg.from.first_name || null, events })); }
  catch (e) {
    await reportError(env, e, 'routeMessage');
    // While a trip request is being filled in, a message that could not be routed is most likely part of it.
    if (filling && !isVoice) return buildRequest(env, uid, chat, filling, text, media, L, lang, null, history);
    return send(env, chat, L.readFail);
  }
  if (mode) await clearMode(env, uid);
  if (r.transcript && logId) await run(env, 'UPDATE chat_log SET text = ? WHERE id = ?', `${kind} ${r.transcript}`.slice(0, 2000), logId);
  const said = text || r.transcript || '';
  const askAgain = async (question) => { await setMode(env, uid, 'clarify', mode?.arg ? `${mode.arg}\n${said}` : said); return send(env, chat, esc(question)); };
  // For a voice note, the router already transcribed it; later steps get the transcript instead of the audio.
  const useText = isVoice && r.transcript ? r.transcript : text;
  const useMedia = isVoice && r.transcript ? [] : media;
  await logEvent(env, 'owner', 'route', t?.id ?? null, r.intent);

  switch (r.intent) {
    case 'trip': return buildRequest(env, uid, chat, filling, useText, useMedia, L, lang, isVoice ? r.transcript : null, history);
    case 'trip_note': {
      const row = await one(env, `SELECT id FROM trips WHERE owner_id = ? AND status IN ('sent', 'offers', 'chosen', 'booked') ORDER BY id DESC LIMIT 1`, uid);
      if (!row) return buildRequest(env, uid, chat, filling, useText, useMedia, L, lang, isVoice ? r.transcript : null, history);
      const tn = await getTrip(env, row.id);
      if (isSearch(env)) {
        // No agent: a new wish changes the search (while choosing), otherwise there is no one to tell.
        if (['sent', 'offers'].includes(tn.status)) return otherOptions(env, tn, said);
        return send(env, chat, L.noAgentNote);
      }
      return noteToAgent(env, msg, tn, chat, L, said, media);
    }
    case 'trip_docs': {
      // His ticket / booking / boarding pass: keep it, read the real flights, set reminders from them.
      const file = msg.document || msg.photo?.[msg.photo.length - 1];
      if (!file) return send(env, chat, esc(r.reply || L.chatFallback), mainKb(L));
      // Gemini now and then reads a clear ticket as "no flights" (once in a full run; 30 of 30 right when repeated):
      // a reading without flights, or one that failed, is done once more, if the first was quick enough.
      let tk = null, failed = null;
      const hasLegs = (x) => !!(x?.is_ticket && (x.flights || []).some((f) => isDateTime(f.departure_local)));
      for (let i = 0, t0 = Date.now(); media.length && i < 2 && !hasLegs(tk) && (i === 0 || Date.now() - t0 < 20000); i++) {
        if (i) await logEvent(env, 'bot', 'parse_again', null, 'ticket');
        try { const x = await whileTyping(env, chat, () => parseTicket(env, media, lang)); if (!tk || hasLegs(x)) tk = x; failed = null; } catch (e) { failed = tk ? null : e; }
      }
      if (failed) { await reportError(env, failed, 'parseTicket'); return send(env, chat, L.readFail); }
      const legs = (tk?.is_ticket && tk.flights || []).filter((x) => isDateTime(x.departure_local));
      let td = await tripForTicket(env, uid, legs);
      if (!td && tk?.is_ticket && tk.flights?.some((x) => isDateTime(x.departure_local))) td = await tripFromTicket(env, uid, tk, L); // booked elsewhere
      if (!td) return send(env, chat, L.ticketNoTrip);
      await run(env, 'INSERT INTO documents (trip_id, name, file_id, created_at) VALUES (?, ?, ?, ?)', td.id, msg.document?.file_name || 'photo.jpg', file.file_id, Date.now());
      await logEvent(env, 'owner', 'documents', td.id, { file: msg.document?.file_name || 'photo', ticket: tk });
      return applyTicket(env, td, tk, L, lang, chat);
    }
    case 'trip_status': return t ? sendStatus(env, chat, L, lang, t) : send(env, chat, L.noTripTell);
    case 'trip_finish': { // the trip happened: stop reminders and close it (not a cancellation)
      // The trip he is on: the latest one whose flight has already left; else his only/next booked one.
      const row = await one(env, `SELECT id FROM trips WHERE owner_id = ? AND status IN ('booked', 'chosen')
        ORDER BY (flight_at IS NOT NULL AND flight_at <= ?) DESC, CASE WHEN flight_at <= ? THEN -flight_at ELSE flight_at END LIMIT 1`, uid, Date.now(), Date.now());
      // No booked trip: the request he has open (options shown, or still being filled in) is what he means.
      const target = row ? await getTrip(env, row.id) : t;
      return target ? finishTrip(env, target, L, chat) : send(env, chat, L.noTrip);
    }
    case 'trip_cancel':
      if (!t) return send(env, chat, L.noCancel);
      { // With more than one open trip, "cancel" may mean another one: ask first (the question names the trip).
        const open = (await one(env, `SELECT COUNT(*) c FROM trips WHERE owner_id = ? AND status IN (${OPEN.map(() => '?').join(', ')})`, uid, ...OPEN)).c;
        return ['collecting', 'draft'].includes(t.status) && open === 1 ? cancelTrip(env, t, 'owner') : askCancel(env, t);
      }
    case 'event':
      if (r.question || !isDate(r.ev_date)) return askAgain(r.question || L.chatFallback);
      if (!(await addEvent(env, uid, chat, L, lang, r))) return askAgain(L.eventPast);
      return;
    case 'event_change': { // cancel or move an event already in his calendar
      const res = await changeEvent(env, uid, chat, L, lang, r);
      if (res === 'when') return askAgain(r.question || L.moveWhen);
      if (res === 'past') return askAgain(L.movePast);
      return;
    }
    case 'events_many': return importEvents(env, uid, chat, L, lang, useText, useMedia);
    case 'reminder':
      if (r.question || !isDate(r.rm_date)) return askAgain(r.question || L.chatFallback);
      if (!(await addReminder(env, uid, chat, L, lang, r))) return askAgain(L.reminderPast);
      return;
    case 'translate': {
      const src = r.tr_text || (isVoice ? r.transcript : null);
      return doTranslate(env, chat, L, lang, src, src ? [] : media, r.tr_target);
    }
    case 'letter': return doLetter(env, uid, chat, L, lang, r.lt_request || said, msg.from.first_name);
    case 'agenda': {
      const from = isDate(r.ag_from) ? r.ag_from : localISODate(env);
      let to = isDate(r.ag_to) && r.ag_to >= from ? r.ag_to : from;
      if (to > addDaysISO(from, 366)) to = addDaysISO(from, 366); // up to a year, in one message
      return showAgenda(env, uid, chat, L, lang, from, to);
    }
    case 'reminders_list': return listReminders(env, uid, chat, L, lang);
    case 'off_topic': // fixed text: no Gemini writing for unrelated questions
      if (filling && hardMissing(filling.fields).length) return reaskPending(env, chat, filling, modeL(env, L), L.notUnderstood);
      return send(env, chat, L.offTopic, mainKb(L));
    default:
      if (filling && hardMissing(filling.fields).length && filling.updated_at > Date.now() - HOUR) return reaskPending(env, chat, filling, modeL(env, L), esc(r.reply || L.notUnderstood));
      return send(env, chat, esc(r.reply || L.chatFallback), mainKb(L));
  }
}

// The next message after a button: translate it, write a letter from it, pass it to the agent, ...
async function handleMode(env, msg, uid, chat, L, lang, mode, text, media, isVoice) {
  if (mode.mode === 'translate') {
    await setMode(env, uid, 'translate', mode.arg); // stay in translate mode
    return doTranslate(env, chat, L, lang, media.length ? null : text, media, mode.arg || null);
  }
  let said = text;
  if (!said && isVoice) {
    await typing(env, chat);
    try { said = await transcribe(env, media); } catch (e) { await reportError(env, e, 'transcribe'); return send(env, chat, L.readFail); }
  }
  await clearMode(env, uid);
  switch (mode.mode) {
    case 'letter': return said ? doLetter(env, uid, chat, L, lang, said, msg.from.first_name) : send(env, chat, L.letterAsk);
    case 'revise': return said ? doRevise(env, uid, chat, L, +mode.arg, said) : send(env, chat, L.reviseAsk);
    case 'agent': {
      const t = await getTrip(env, +mode.arg);
      if (!t || t.owner_id !== uid || !WITH_AGENT.includes(t.status)) return send(env, chat, L.staleBtn);
      return noteToAgent(env, msg, t, chat, L, said, media);
    }
    case 'flight_time': return setFlightTime(env, uid, chat, L, lang, +mode.arg, said);
  }
  return send(env, chat, L.chatFallback);
}

async function noteToAgent(env, msg, t, chat, L, said, media) {
  const A = AL(env);
  await toAgent(env, t, `${A.note(t.code)}\n"${said || A.fileAttached}"`, 'note');
  // A real agent also gets the original file (voice note, photo, PDF).
  if (!isMock(env) && media.length) await tg(env, 'forwardMessage', { chat_id: env.AGENT_CHAT_ID, from_chat_id: chat, message_id: msg.message_id, ...(t.agent_thread_id ? { message_thread_id: t.agent_thread_id } : {}) });
  return send(env, chat, L.passedOn);
}

async function setFlightTime(env, uid, chat, L, lang, tripId, said) {
  const t = await getTrip(env, tripId);
  if (!t || t.owner_id !== uid) return send(env, chat, L.staleBtn);
  let w;
  try { w = await parseWhen(env, said || ''); } catch (e) { await reportError(env, e, 'parseWhen'); return send(env, chat, L.readFail); }
  // Not a date and time: say so once, with the button to try again; the next message is handled normally.
  if (!isDate(w.date) || !isTime(w.time)) return send(env, chat, L.flightTimeBad, kb([[[L.btnFlightTime, `tf:${t.id}`]]]));
  if (!['sent', 'offers', 'chosen', 'booked'].includes(t.status)) return send(env, chat, L.staleBtn);
  await logEvent(env, 'owner', 'flight_time', t.id, `${w.date}T${w.time}`);
  if (t.chosen == null || !t.offers[t.chosen]) { t.offers.push({ label: L.ticketWord, refund: 'unknown' }); t.chosen = t.offers.length - 1; }
  const o = t.offers[t.chosen];
  o.outbound_datetime = `${w.date}T${w.time}`; o.date_out = w.date;
  if (o.outbound && !o.outbound.startsWith(w.time)) o.outbound = w.time;
  if (t.status !== 'booked') { // he booked it (a ticket without a readable time, or he typed the time): it is booked now
    t.fields.date_from = w.date;
    return finishBooking(env, t, 'ticket');
  }
  t.fields.date_from = w.date;
  t.flight_at = zonedToUtc(env, o.outbound_datetime, o.out_tz);
  t.done_at = doneAt(env, t);
  await saveTrip(env, t);
  await run(env, 'DELETE FROM reminders WHERE trip_id = ? AND sent_at IS NULL', t.id);
  await scheduleFlightReminders(env, t);
  return sendBooked(env, chat, L, lang, t, `${L.flightTimeSet}\n\n`, '');
}

// When a booked trip closes by itself: the day after the return, or 2 days after a one-way (or undated) flight.
function doneAt(env, t) {
  const back = t.fields.one_way ? null : localToUtc(env, t.fields.date_to);
  return back != null ? back + DAY : (t.flight_at ? t.flight_at + 2 * DAY : null);
}

// The return flight's departure in UTC: only when its time zone is known (a guess could put the reminder hours off).
const backAt = (env, o) => (o && isDateTime(o.return_datetime) && o.return_tz ? zonedToUtc(env, o.return_datetime, o.return_tz) : null);

async function scheduleFlightReminders(env, t) {
  const now = Date.now(), back = t.fields.one_way ? null : backAt(env, t.offers[t.chosen]);
  for (const [type, at] of [
    ['checkin', t.flight_at && t.flight_at - DAY], ['leave', t.flight_at && t.flight_at - 3 * HOUR],
    ['checkin_back', back && back - DAY], ['leave_back', back && back - 3 * HOUR],
  ]) {
    if (at && at > now) await run(env, 'INSERT INTO reminders (trip_id, type, due_at) VALUES (?, ?, ?)', t.id, type, at);
  }
}

// ======================= My trips section =======================

async function tripsMenu(env, uid, chat, L, lang) {
  const t = await activeTrip(env, uid);
  const rows = [[[L.btnNewTrip, 'nt'], [L.btnAllTrips, 'mt']]];
  if (t) rows.unshift([[L.btnCurrentTrip, `tv:${t.id}`, 'primary']]);
  const text = `${L.tripsTitle}\n\n${t ? statusText(env, L, lang, t) + '\n\n' : ''}${L.tripsHint}`;
  const pic = !L.pic ? null : !t ? { banner: true } : statusPicture(env, L, lang, t);
  const html = (t ? statusRich(env, L, lang, t) : R.h(3, L.tripsTitle)) + R.footer(L.tripsHint) + R.buttons(kb(rows));
  return sendRich(env, chat, html, text, async () => (pic && await sendPicture(env, chat, 'trips', () => (pic.banner ? bannerSvg({ title: L.pic.tiles[0][0], sub: L.pic.tripsSub }) : tripSvg(pic)), L.tripsHint, kb(rows), text))
    || send(env, chat, text, kb(rows)));
}

// One trip: route, dates, booking, documents, and what can be done with it now.
async function tripCard(env, chat, L, lang, t) {
  L = modeL(env, L);
  const f = t.fields, o = t.chosen != null ? t.offers[t.chosen] : null, n = nights(f.date_from, f.date_to);
  const docs = await all(env, 'SELECT id FROM documents WHERE trip_id = ?', t.id);
  const lines = [`<b>✈️ ${route(L, t)}</b> · ${t.code}`, `${L.statusLabel}: <b>${L.statusWord[t.status] || t.status}</b>`];
  if (f.date_from || f.date_flex) lines.push(`🗓 ${esc(datesLine(L, f, lang, '—'))}`);
  if (f.travelers) lines.push(`👤 ${L.travelers}: ${esc(f.travelers)}${f.traveler_names ? ` (${esc(f.traveler_names)})` : ''}`);
  if (o) {
    const known = o.src !== 'aviasales' && !isSearch(env); // without an agent nobody states a hotel or refund terms: no empty lines
    lines.push(card([`<b>${L.bookingTitle}: ${esc(o.label)} · ${esc(money(o, lang))}</b>`,
      `✈️ ${L.flight}: ${esc([o.airline, o.outbound, o.stops].filter(Boolean).join(' · ') || L.notStated)}`,
      o.return ? `🛬 ${L.back}: ${esc(o.return)}` : null,
      o.hotel || known ? `🏨 ${L.hotel}: ${esc([o.hotel, o.distance].filter(Boolean).join(' · ') || L.notStated)}` : null,
      o.baggage ? `🧳 ${L.baggage}: ${esc(o.baggage)}` : null,
      known || (o.refund && o.refund !== 'unknown') ? `↩️ ${L.cancellation}: ${esc(refundWord(o.refund, lang))}${o.refund_note ? ` (${esc(o.refund_note)})` : ''}` : null]));
  }
  if (t.flight_at) lines.push(`🛫 ${fmtLocal(env, t.flight_at, lang)}`);
  if (t.status === 'sent' && t.due_at && !isSearch(env)) lines.push('', L.agentDue(fmtLocal(env, t.due_at, lang)));

  const rows = [];
  if (t.status === 'draft') rows.push([[L.btnApprove, `ap:${t.id}`]]);
  if (t.status === 'offers') rows.push([[L.btnOptions, `ov:${t.id}`]]);
  if (docs.length) rows.push([[L.btnDocs(docs.length), `td:${t.id}`]]);
  if (WITH_AGENT.includes(t.status) && !isSearch(env)) rows.push([[L.btnWriteAgent, `aw:${t.id}`]]);
  if (isSearch(env) && o && ['chosen', 'booked'].includes(t.status)) rows.push([[L.btnBookingLinks, `bl:${t.id}`]]);
  if (isSearch(env) && t.status === 'chosen') rows.push([[L.btnBooked, `bk:${t.id}`]]);
  if (['booked', 'done'].includes(t.status) && o) rows.push([[L.btnTripIcs, `tc:${t.id}`]]);
  if (t.status === 'booked' && !t.flight_at) rows.push([[L.btnFlightTime, `tf:${t.id}`]]);
  if (t.status === 'booked') rows.push([[L.btnFinishTrip, `tz:${t.id}`]]); // it happened: stop reminders (not a cancellation)
  if (OPEN.includes(t.status)) rows.push([[L.btnCancelTrip, `tx:${t.id}`]]);
  const pic = tripPicture(L, t, L.pic?.trip, [
    f.date_from || f.date_flex ? [L.dates, datesLine(L, f, lang, '—')] : null,
    f.travelers ? [L.travelers, `${f.travelers}${f.traveler_names ? ` (${f.traveler_names})` : ''}`] : null,
    o ? [L.bookingTitle, `${o.label} · ${money(o, lang)}`] : null,
    o ? [L.flight, [o.airline, o.stops].filter(Boolean).join(' · ')] : null,
    o?.outbound ? [L.out, o.outbound] : null, o?.return ? [L.back, o.return] : null, o?.hotel ? [L.hotel, o.hotel] : null,
    t.flight_at && !o?.outbound ? [L.flightWord, fmtLocal(env, t.flight_at, lang)] : null,
  ], { badge: L.statusWord[t.status] || t.status, badgeColor: BADGE[t.status] || 'blue' });
  const under = `<b>✈️ ${route(L, t)}</b> · ${t.code}${t.status === 'sent' && t.due_at && !isSearch(env) ? '\n' + L.agentDue(fmtLocal(env, t.due_at, lang)) : ''}`;
  const html = R.h(3, `✈️ ${route(L, t)}`) + R.p(`${R.mark(esc(L.statusWord[t.status] || t.status))} · ${t.code}`)
    + R.kv(cardRows(L, lang, f, pic?.rows)) + (t.status === 'sent' && t.due_at && !isSearch(env) ? R.p(L.agentDue(fmtLocal(env, t.due_at, lang))) : '') + R.buttons(kb(rows));
  return sendRich(env, chat, pic ? html : '', lines.join('\n'), async () => (pic && await sendPicture(env, chat, 'trip', () => tripSvg(pic), under, kb(rows), lines.join('\n'))) || send(env, chat, lines.join('\n'), kb(rows)));
}

// The options: a picture of the flights (draw.js) with the links and the hotels under it; the same as text when the
// picture cannot be made (options written by Gemini have no exact times to draw, a name in letters the font lacks).
async function offersMessage(env, t, L, lang) {
  const rows = t.offers.map((o, i) => [[`${i === t.recommended ? '★ ' : ''}${o.label} · ${money(o, lang)}`, `ch:${t.id}:${i}:${offersVer(t)}`, i === t.recommended ? 'primary' : '']]);
  rows.push([[L.btnOther, `ot:${t.id}`]]);
  const pic = optionsPicture(L, lang, t), text = compareText(env, L, lang, t);
  return sendRich(env, t.owner_id, offersRich(env, L, lang, t), text, async () => (pic && await sendPicture(env, t.owner_id, 'options', () => optionsSvg(pic), offersCaption(env, L, lang, t), kb(rows)))
    || send(env, t.owner_id, text, kb(rows)));
}

// The options as a rich message: each option is a small heading (number, price), two or three tight lines (flight,
// out, back) and its own buttons right under it, so three options fit on one phone screen. Then the hotels,
// where the prices come from, and "other options" last.
function offersRich(env, L, lang, t) {
  const f = t.fields, n = Number(f.travelers) || 1, real = t.offers.some((o) => o.src === 'aviasales'), P = L.pic;
  if (!P) return '';
  const out = [R.h(3, `${esc(f.origin || L.origin)} → ${esc(f.destination)}`), R.p(`${esc(datesShort(L, f, lang, '—'))} · 👤 ${n} · ${t.code}`)];
  if (f.offers_note) out.push(R.quote(`ℹ️ ${esc(f.offers_note)}`));
  const hm = (iso) => String(iso || '').slice(11, 16);
  t.offers.forEach((o, i) => {
    const best = i === t.recommended, why = best && t.reason ? `<i>${L.why(esc(o.label))}: ${esc(t.reason)}</i>` : '';
    out.push(R.h(4, `${best ? '⭐ ' : ''}${esc(o.label)} · ${esc(money(o, lang))}${real ? (n > 1 ? ` (${L.forPeople(n)})` : '') : priceSplit(L, o)}${best ? ` ${R.mark(P.tag)}` : ''}`));
    const timed = o.src === 'aviasales' && /T\d\d:\d\d/.test(o.outbound_datetime || '');
    out.push(R.lines(real ? [
      `✈️ ${esc([o.airline, o.stops].filter(Boolean).join(' · '))}`,
      // "18-dekabr, 07:35 → 11:35 · 5 soat": the date and time as the fare gives them, then the landing time and the time in the air
      `🛫 ${esc(timed ? String(o.outbound).split(' · ')[0] : o.outbound)}${timed && o.arrive_local ? ` → ${hm(o.arrive_local)}` : ''}${timed && o.duration_min ? ` · ${P.dur(Math.floor(o.duration_min / 60), o.duration_min % 60)}` : ''}`,
      o.return ? `🛬 ${esc(o.return)}` : null, why,
    ] : [
      `✈️ ${esc([o.airline, o.outbound, o.stops].filter(Boolean).join(' · ') || L.notStated)}`,
      o.return ? `🛬 ${esc(o.return)}` : null,
      `🏨 ${esc([o.hotel, o.distance].filter(Boolean).join(' · ') || L.notStated)}`,
      o.baggage ? `🧳 ${esc(o.baggage)}` : null,
      `↩️ ${esc(refundWord(o.refund, lang))}${o.refund_note ? ` (${esc(o.refund_note)})` : ''}`, why,
    ]));
    out.push(R.buttons(kb([[[`${best ? '★ ' : ''}${P.choose}`, `ch:${t.id}:${i}:${offersVer(t)}`, best ? 'primary' : ''], ...optionLinks(env, L, t, o)]])));
  });
  const hh = f.hotels;
  if (real && hh && hh.checkin && hh.checkout) {
    const url = (stars) => bookingComUrl(f, { date_out: hh.checkin, date_back: hh.checkout }, { stars });
    const lead = L.hotelsTitle('', '').split('\n')[1];
    out.push(R.h(4, L.hotelsShort(drange(hh.checkin, hh.checkout, lang)).replace(/<\/?b>/g, '').replace(/:$/, '')),
      R.p([lead, hh.assumed ? L.hotelOneNight : ''].filter(Boolean).join('\n')),
      R.buttons(kb([[['5★', url(5)], ['4★', url(4)], ['3★', url(3)], [L.hotelsAll, url(null)]]])));
  } else if (real && f.hotel_hint) out.push(R.p(L.hotelNeedsDates));
  if (real || t.offers.some((o) => o.flight_link || o.date_out)) out.push(R.footer(real ? `${L.pricesAviasales} ${L.fareTerms}` : f.price_source === 'aviasales' ? L.pricesAviasales : L.pricesApprox));
  out.push(R.buttons(kb([[[L.btnOther, `ot:${t.id}`]]]))); // buttons always end the message: nothing is written under them
  return out.join('');
}

function optionsPicture(L, lang, t) {
  const f = t.fields, n = Number(f.travelers) || 1, P = L.pic;
  if (!P || !t.offers.length || !t.offers.every((o) => o.src === 'aviasales' && /T\d\d:\d\d/.test(o.outbound_datetime || ''))) return null;
  const title = `${f.origin || L.origin} → ${f.destination || ''}`;
  if (!drawable(title) || !t.offers.every((o) => drawable(o.airline))) return null;
  return {
    title, sub: `${datesLine(L, f, lang, '—')} · ${L.travelers}: ${n}`, tag: P.tag,
    options: t.offers.map((o, i) => {
      const [name, code] = String(o.airline || '').split(' · '), date = String(o.outbound || '').replace(/, \d\d:\d\d.*$/, '');
      const arr = o.arrive_local || '', nextDay = arr && arr.slice(0, 10) !== o.outbound_datetime.slice(0, 10);
      return {
        n: i + 1, name, code: code || '', best: i === t.recommended,
        price: Number(o.total_price).toLocaleString('en-US').replace(/,/g, ' ') + (o.currency && o.currency !== 'USD' ? ' ' + o.currency : ' $'), priceNote: n > 1 ? L.forPeople(n) : '',
        dep: o.outbound_datetime.slice(11, 16), arr: arr.slice(11, 16), arrNote: nextDay ? dshort(arr, lang) : '',
        dur: o.duration_min ? P.dur(Math.floor(o.duration_min / 60), o.duration_min % 60) : '', stops: o.stops || '', direct: o.transfers === 0,
        date, dateOff: /\([+-]\d+\)/.test(date), back: o.return ? `${L.back}: ${o.return}` : '',
      };
    }),
  };
}

// Under the picture: the links of each option, the hotels, why this one, where the prices come from.
function offersCaption(env, L, lang, t) {
  const f = t.fields, h = f.hotels, out = [`<b>${L.nOptions(t.offers.length)} · ${esc(f.destination)}</b> · ${t.code}`];
  if (f.offers_note) out.push(`ℹ️ <i>${esc(f.offers_note)}</i>`);
  out.push('', ...t.offers.map((o, i) => `${i === t.recommended ? '⭐ ' : ''}<b>${esc(o.label)}</b> ${linksLine(env, L, t, o) || ''}`));
  if (h && h.checkin && h.checkout) {
    const link = (label, stars) => `<a href="${href(bookingComUrl(f, { date_out: h.checkin, date_back: h.checkout }, { stars }))}">${label}</a>`;
    out.push('', `${L.hotelsShort(`${dshort(h.checkin, lang)} – ${dshort(h.checkout, lang)}`)} ${link('5★', 5)} · ${link('4★', 4)} · ${link('3★', 3)} · ${link(L.hotelsAll, null)}`, h.assumed ? L.hotelOneNight : null);
  } else if (f.hotel_hint) out.push('', L.hotelNeedsDates);
  if (t.recommended != null && t.reason && t.offers[t.recommended]) out.push('', `<i>${L.why(esc(t.offers[t.recommended].label))}: ${esc(t.reason)}</i>`);
  out.push('', `<i>${L.pricesAviasales} ${L.fareTerms}</i>`);
  return out.filter((x) => x !== null).join('\n');
}

// heardText: transcript of a voice note, when the router already made one.
// history: recent conversation; heardText: transcript of a voice note (logged, not echoed back).
async function buildRequest(env, uid, chat, t, text, media, L, lang, heardText = null, history = '') {
  L = modeL(env, L);
  if (!t) {
    t = await createTrip(env, uid);
    // A new request replaces his older ones that are not booked or being booked: their searches stop, and their
    // late results can no longer arrive under the new request.
    for (const r of await all(env, `SELECT id FROM trips WHERE owner_id = ? AND id <> ? AND status IN ('collecting', 'draft', 'sent', 'offers')`, uid, t.id)) {
      const old = await getTrip(env, r.id);
      try { await setStatus(env, old, 'cancelled', 'bot'); } catch (e) { if (!e.stale) throw e; continue; }
      await run(env, 'UPDATE jobs SET done_at = ? WHERE trip_id = ? AND done_at IS NULL', Date.now(), old.id);
      await logEvent(env, 'bot', 'superseded', old.id, t.code);
    }
  }
  let r;
  const read = () => parseRequest(env, t.fields, text, media, lang, history);
  const dateless = (x) => !x.date_from && !x.date_to && !x.date_flex && !x.window_from;
  try {
    r = await whileTyping(env, chat, async () => {
      const a = await read();
      // He wrote a date and the reading has none: Gemini now and then leaves a field out (seen once in a full run,
      // not repeatable). Read the message once more instead of asking him "when?" again.
      if (!DATED.test(text || '') || !dateless(a)) return a;
      await logEvent(env, 'bot', 'parse_again', t.id, String(text).slice(0, 200));
      const b = await read().catch(() => null);
      return b && !dateless(b) ? b : a;
    });
  } catch (e) { await reportError(env, e, 'parseRequest'); return send(env, chat, L.readFail); }

  // Take Gemini's values, then drop anything that cannot be right.
  const before = { ...t.fields };
  for (const k of FIELD_KEYS) if (r[k] != null && r[k] !== '') t.fields[k] = r[k];
  if (r.date_to && r.one_way !== true) t.fields.one_way = false; // he gave a return date: not one-way any more
  if (r.destination && !r.destination_unknown) delete t.fields.destination_unknown; // a real place now
  if (r.destination && r.destination !== before.destination && !r.destination_kind) t.fields.destination_kind = 'city'; // a new place named without a kind
  if (r.date_from && r.date_from !== before.date_from && !r.date_flex) { delete t.fields.date_flex; delete t.fields.window_from; delete t.fields.window_to; }
  // The other way round: he now gives approximate dates and no exact day, so an exact day from before no longer holds.
  if ((r.date_flex || r.window_from) && !r.date_from) { delete t.fields.date_from; if (!r.date_to) delete t.fields.date_to; }
  for (const k of ['date_from', 'date_to', 'window_from', 'window_to']) if (t.fields[k] && !isDate(t.fields[k])) delete t.fields[k];
  for (const k of ['origin_iata', 'destination_iata']) if (t.fields[k] && !/^[A-Z]{3}$/.test(t.fields[k])) delete t.fields[k];
  if (t.fields.date_from && t.fields.date_to && t.fields.date_to < t.fields.date_from) delete t.fields.date_to;
  if (t.fields.travelers != null && !(Number.isInteger(+t.fields.travelers) && +t.fields.travelers >= 1 && +t.fields.travelers <= 20)) delete t.fields.travelers;
  t.fields.origin ||= L.origin;
  await logEvent(env, 'owner', 'request_input', t.id, { text, media: media.map((m) => m.mime), transcript: heardText || r.transcript || null, fields: t.fields });

  if (t.fields.destination_kind !== 'country') delete t.fields.city_options;
  return showRequest(env, chat, t, L, lang, !!r.wants_search);
}

// The request card. autoSearch: he asked for the flights ("roʻyxatini ber"), so search right away if it is complete.
// The 4 most popular cities of a country as buttons, two per row, and "other city" (he types its name).
const cityRows = (t, L) => {
  if (!hardMissing(t.fields).includes('city')) return [];
  const b = (t.fields.city_options || []).slice(0, 4).map((c, i) => [`📍 ${c.name}`, `dc:${t.id}:${i}`]);
  const rows = b.reduce((r, x, i) => (i % 2 ? r[r.length - 1].push(x) : r.push([x]), r), []);
  return [...rows, [[L.btnOtherCity, `dco:${t.id}`]]];
};

// A request is waiting for where or when, and his message did not give it (a greeting, a random word): ask again,
// with the city buttons, instead of a generic answer.
function reaskPending(env, chat, t, L, lead) {
  const hard = hardMissing(t.fields);
  const q = `<b>${L.askMissing(hard.map((k) => askLabel(L, t.fields, k)).join(', '))}</b>${hard.includes('city') ? '\n' + L.cityHint : ''}`;
  return send(env, chat, `${lead ? lead + '\n\n' : ''}${q}`, kb([...cityRows(t, L), [[L.btnCancel, `cx:${t.id}`]]]));
}

async function showRequest(env, chat, t, L, lang, autoSearch = false) {
  if (t.fields.one_way) delete t.fields.date_to;
  const hard = hardMissing(t.fields), soft = softMissing(t.fields);
  const hint = !t.fields.flight_pref && !t.fields.hotel ? L.optionalHint : '';
  if (hard.length) {
    // Where or when is missing: show the card and ask for it (and the optional items) in one message.
    if (t.status !== 'collecting') await setStatus(env, t, 'collecting', 'owner'); else await saveTrip(env, t);
    const ask = [`<b>${L.askMissing(hard.map((k) => askLabel(L, t.fields, k)).join(', '))}</b>`, hard.includes('city') ? L.cityHint : '', soft.length ? L.askOptional(soft.map((k) => L.field[k]).join(', ')) : '', hint].filter(Boolean).join('\n');
    return sendDraft(env, chat, L, lang, t, ask, kb([...cityRows(t, L), [[L.btnCancel, `cx:${t.id}`]]]));
  }
  // Enough to send. Optional gaps are asked, but the approve button is always there.
  t.draft_at = Date.now(); t.nudged = 0;
  await setStatus(env, t, 'draft', 'owner');
  if (autoSearch) { await sendDraft(env, chat, L, lang, t, ''); return approve(env, t); }
  const ask = [soft.length ? L.askOptional(soft.map((k) => L.field[k]).join(', ')) : '', soft.length ? hint : ''].filter(Boolean).join('\n');
  return sendDraft(env, chat, L, lang, t, ask, kb([[[L.btnApprove, `ap:${t.id}`]], [[L.btnEdit, `ed:${t.id}`], [L.btnCancel, `cx:${t.id}`]]]));
}

// ======================= commands =======================

async function ownerCommand(env, msg, text) {
  const chat = msg.chat.id, uid = msg.from.id;
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ').trim();
  const c = cmd.toLowerCase().replace(/@.*$/, '');

  // Maintenance output is not part of his conversation: it stays out of chat_log (and so out of Gemini's context).
  const quiet = { ...env, noChatLog: true };
  if (isMaintainer(env, uid) && /^\/(file|chat)_\d+$/.test(c)) return ADMIN[c.slice(0, 5)](quiet, chat, c.slice(6)); // tappable links from /inbox, /files, /chat
  // (/fire sends users their real reminders: those are part of their conversation and stay in the log)
  if (isMaintainer(env, uid) && ADMIN[c]) return ADMIN[c](c === '/fire' ? env : quiet, chat, arg);
  if (!isOwner(env, uid)) return;
  await logChat(env, uid, 'in', c === '/passport' ? '/passport (hidden)' : text);

  if (c === '/uz' || c === '/ru') return chooseLanguage(env, uid, chat, c.slice(1));
  if (c === '/lang' || c === '/language') return askLanguage(env, chat);
  const lang = await getLang(env, uid);
  if (!lang) return askLanguage(env, chat); // first contact: pick a language before anything else
  const L = O[lang];
  await clearMode(env, uid); // any command ends translate mode etc.

  switch (c) {
    case '/start':
    case '/help':
    case '/menu':
      return sendWelcome(env, chat, L);
    case '/today': { const d = localISODate(env); return showAgenda(env, uid, chat, L, lang, d, d); }
    case '/plain': await setLook(env, uid, 'plain'); return send(env, chat, L.lookPlain);
    case '/rich': await setLook(env, uid, null); return send(env, chat, L.lookRich);
    case '/reminders': return listReminders(env, uid, chat, L, lang);
    case '/new': return send(env, chat, L.whereWhen);
    case '/status': { const t = await activeTrip(env, uid); return t ? sendStatus(env, chat, L, lang, t) : send(env, chat, L.noTripTell); }
    case '/trips': return myTrips(env, L, lang, uid, chat);
    case '/cancel': { const t = await activeTrip(env, uid); return t ? askCancel(env, t) : send(env, chat, L.noCancel); }
    case '/passport': {
      if (!arg) return send(env, chat, modeL(env, L).passportHow);
      await run(env, 'INSERT INTO travelers (telegram_id, name, passport_enc, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET passport_enc = excluded.passport_enc, updated_at = excluded.updated_at',
        uid, msg.from.first_name || null, await encrypt(env, arg), Date.now());
      await logEvent(env, 'owner', 'passport_saved');
      await tg(env, 'deleteMessage', { chat_id: chat, message_id: msg.message_id }).catch(() => {});
      return send(env, chat, L.passportSaved);
    }
    default: return send(env, chat, L.unknownCmd);
  }
}

async function myTrips(env, L, lang, uid, chat) {
  const rows = await all(env, 'SELECT id, status, fields FROM trips WHERE owner_id = ? ORDER BY id DESC LIMIT 10', uid);
  if (!rows.length) return send(env, chat, L.noTripsYet);
  return send(env, chat, `<b>${L.yourTrips}</b>`, kb(rows.map((r) => {
    const f = JSON.parse(r.fields || '{}');
    return [[`${code(r.id)} · ${f.destination || '?'} · ${f.date_from ? dshort(f.date_from, lang) : f.date_flex || '?'} · ${modeL(env, L).statusWord[r.status] || r.status}`, `tv:${r.id}`]];
  })));
}

// Names for maintainer output: members table, else the Telegram id.
async function whoIs(env) {
  const m = new Map((await all(env, 'SELECT telegram_id, name, username FROM members')).map((r) => [r.telegram_id, r.name || (r.username && '@' + r.username)]));
  const seen = await all(env, `SELECT from_id, json_extract(raw, '$.from.first_name') name FROM inbox WHERE id IN (SELECT MAX(id) FROM inbox WHERE from_id IS NOT NULL GROUP BY from_id)`).catch(() => []);
  for (const r of seen) if (r.name && !m.get(r.from_id)) m.set(r.from_id, r.name);
  return (id) => (m.get(+id) ? `${m.get(+id)} (${id})` : String(id));
}

const ADMIN = {
  async '/invite'(env, chat, arg) { // /invite @username: they get access the moment they write to the bot
    const u = String(arg || '').trim().replace(/^@/, '').replace(/^https?:\/\/t\.me\//, '');
    if (!/^[A-Za-z0-9_]{4,32}$/.test(u)) return send(env, chat, 'Usage: /invite @username');
    await run(env, 'INSERT OR REPLACE INTO invites (username, created_at) VALUES (?, ?)', u, Date.now());
    await logEvent(env, 'owner', 'invite', null, u);
    return send(env, chat, `✅ @${esc(u)} is invited: the first time they write to the bot they get access (you will be told). /users to see invites.`);
  },
  async '/users'(env, chat) { // who can use the bot; approved members can be removed here
    const members = await all(env, 'SELECT * FROM members ORDER BY added_at');
    const invites = await all(env, 'SELECT username FROM invites ORDER BY created_at');
    const lines = [`Owner: <code>${esc(env.OWNER_ID)}</code>`, ...adminIds(env).map((id) => `Admin (wrangler.toml): <code>${esc(id)}</code>`),
      ...members.map((m) => `Admin (approved): ${esc(m.name || '')}${m.username ? ' @' + esc(m.username) : ''} <code>${m.telegram_id}</code>`),
      ...invites.map((i) => `Invited, not joined yet: @${esc(i.username)}`)];
    return send(env, chat, `<b>Users</b>\n${lines.join('\n')}\n\nNew people: they write to the bot, you get a "Give access" button.`,
      members.length ? kb(members.map((m) => [[`🗑 Remove ${m.name || m.username || m.telegram_id}`.slice(0, 60), `mr:${m.telegram_id}`]])) : {});
  },
  async '/alltrips'(env, chat) { // every user's trips (the user command /trips shows your own)
    const rows = await all(env, 'SELECT id, status, fields, updated_at FROM trips ORDER BY id DESC LIMIT 15');
    return send(env, chat, rows.length ? rows.map((r) => `${code(r.id)} · ${r.status} · ${esc(JSON.parse(r.fields || '{}').destination || '?')} · ${fmtLocal(env, r.updated_at)}`).join('\n') : 'No trips.');
  },
  async '/trip'(env, chat, arg) {
    const t = await getTrip(env, parseInt(String(arg).replace(/\D/g, ''), 10));
    if (!t) return send(env, chat, 'Usage: /trip T-0001');
    return send(env, chat, `<pre>${esc(JSON.stringify(t, null, 1)).slice(0, 3800)}</pre>`);
  },
  async '/log'(env, chat, arg) {
    const n = Math.min(parseInt(arg, 10) || 20, 50);
    const rows = await all(env, 'SELECT * FROM events ORDER BY id DESC LIMIT ?', n);
    return send(env, chat, `<pre>${esc(rows.reverse().map((e) => `${hmLocal(env, e.ts)} ${e.actor} ${e.action}${e.trip_id ? ' ' + code(e.trip_id) : ''}${e.detail ? ' · ' + String(e.detail).replace(/\s+/g, ' ').slice(0, 80) : ''}`).join('\n')).slice(0, 3800)}</pre>`);
  },
  async '/setstatus'(env, chat, arg) {
    const [id, st] = arg.split(/\s+/);
    const t = await getTrip(env, parseInt(String(id).replace(/\D/g, ''), 10));
    const ok = ['collecting', 'draft', 'sent', 'offers', 'chosen', 'booked', 'done', 'cancelled'];
    if (!t || !ok.includes(st)) return send(env, chat, 'Usage: /setstatus T-0001 ' + ok.join('|'));
    await setStatus(env, t, st, 'admin');
    return send(env, chat, `${t.code} is now ${st}.`);
  },
  async '/fire'(env, chat, arg) {
    const id = parseInt(String(arg).replace(/\D/g, ''), 10);
    if (!id) return send(env, chat, 'Usage: /fire T-0001 — sends that trip’s pending reminders now');
    await run(env, 'UPDATE reminders SET due_at = ? WHERE trip_id = ? AND sent_at IS NULL', Date.now() - 1, id);
    await runChecks(env);
    return send(env, chat, 'Done.');
  },
  async '/jobs'(env, chat) {
    const rows = await all(env, 'SELECT * FROM jobs WHERE done_at IS NULL ORDER BY due_at');
    return send(env, chat, rows.length ? rows.map((j) => `${j.kind} · ${code(j.trip_id)} · due ${hmLocal(env, j.due_at)}`).join('\n') : 'No pending mock-agent jobs.');
  },
  // Everything people sent the bot is kept (archive.js). /inbox: every message; /files: only those with a file.
  // Both take an optional Telegram id and a count: "/files 116590869 30". /file_<n> shows one as it was sent.
  async '/inbox'(env, chat, arg, onlyFiles = false) {
    const nums = String(arg || '').match(/\d+/g) || [];
    const who = nums.find((n) => n.length > 5), n = Math.min(+(nums.find((x) => x.length <= 5) || 20), 60);
    let rows;
    try {
      rows = await all(env, `SELECT id, ts, from_id, kind, text, file_name, size, saved FROM inbox WHERE kind <> 'button'${onlyFiles ? ' AND file_id IS NOT NULL' : ''}${who ? ' AND from_id = ?' : ''} ORDER BY id DESC LIMIT ?`, ...(who ? [+who] : []), n);
    } catch (e) { if (/no such table/i.test(String(e?.message))) rows = []; else throw e; }
    if (!rows.length) return send(env, chat, onlyFiles ? 'No files yet.' : 'Nothing yet.');
    const names = await whoIs(env);
    const state = { [SAVED.pending]: 'saving…', [SAVED.yes]: 'saved', [SAVED.tooBig]: 'on Telegram only (over 20 MB)', [SAVED.failed]: 'not saved', [SAVED.full]: 'on Telegram only (archive full)', [SAVED.skipped]: 'not saved (no access)' };
    return sendLong(env, chat, rows.map((r) => {
      const file = r.kind === 'text' ? '' : ` · ${r.kind}${r.file_name && !/^(photo\.jpg|voice\.ogg|video(_note)?\.mp4)$/.test(r.file_name) ? ' ' + esc(r.file_name) : ''}${r.size ? ` ${Math.max(1, Math.round(r.size / 1024))} KB` : ''}${r.kind !== 'text' && state[r.saved] && r.size != null ? `, ${state[r.saved]}` : ''}`;
      return `/file_${r.id} · ${fmtLocal(env, r.ts)} · ${esc(names(r.from_id))}${file}${r.text ? ' · ' + esc(r.text.replace(/\s+/g, ' ').slice(0, 80)) : ''}`;
    }).join('\n'));
  },
  async '/files'(env, chat, arg) { return ADMIN['/inbox'](env, chat, arg, true); },
  async '/file'(env, chat, arg) {
    const r = await one(env, 'SELECT * FROM inbox WHERE id = ?', parseInt(String(arg).replace(/\D/g, ''), 10) || 0).catch(() => null);
    if (!r) return send(env, chat, 'Usage: /file_123 (numbers from /inbox or /files)');
    await send(env, chat, `<b>#${r.id}</b> · ${fmtLocal(env, r.ts)} · ${esc((await whoIs(env))(r.from_id))} · ${r.kind}${r.file_name ? ' ' + esc(r.file_name) : ''}`);
    // 1) the original message, exactly as sent (any type); 2) the file by its Telegram id; 3) the saved bytes.
    try { return await tg(env, 'copyMessage', { chat_id: chat, from_chat_id: r.chat_id, message_id: r.message_id }); } catch { /* deleted in his chat */ }
    if (r.file_id) {
      const method = { photo: ['sendPhoto', 'photo'], voice: ['sendVoice', 'voice'], audio: ['sendAudio', 'audio'], video: ['sendVideo', 'video'], video_note: ['sendVideoNote', 'video_note'], animation: ['sendAnimation', 'animation'], sticker: ['sendSticker', 'sticker'] }[r.kind] || ['sendDocument', 'document'];
      const caption = ['sticker', 'video_note'].includes(r.kind) || !r.text ? {} : { caption: r.text.slice(0, 1000) };
      try { return await tg(env, method[0], { chat_id: chat, [method[1]]: r.file_id, ...caption }); } catch { /* Telegram no longer has it */ }
      const bytes = await fileBytes(env, r.id);
      if (bytes) return tgUpload(env, 'sendDocument', { chat_id: chat, ...caption }, 'document', r.file_name || `file_${r.id}`, bytes, r.mime || 'application/octet-stream');
      return send(env, chat, 'This file is no longer on Telegram and its bytes were not saved.');
    }
    const raw = JSON.parse(r.raw || '{}');
    return send(env, chat, r.text ? esc(r.text) : `<pre>${esc(JSON.stringify(raw[r.kind] ?? raw, null, 1)).slice(0, 3500)}</pre>`);
  },
  async '/chat'(env, chat, arg) { // /chat <telegram id> [n]: both sides of one person's chat with the bot (text; files are in /files)
    const [id, cnt] = String(arg || '').split(/\s+/);
    if (!/^\d+$/.test(id || '')) {
      const rows = await all(env, 'SELECT owner_id, COUNT(*) c, MAX(ts) last FROM chat_log GROUP BY owner_id ORDER BY last DESC');
      const names = await whoIs(env);
      return send(env, chat, rows.length ? `Tap one (or /chat 123456 50 for the last 50 lines):\n\n${rows.map((r) => `/chat_${r.owner_id} · ${esc(names(r.owner_id))} · ${r.c} lines · last ${fmtLocal(env, r.last)}`).join('\n')}` : 'No chats.');
    }
    const rows = await all(env, 'SELECT dir, text, ts FROM chat_log WHERE owner_id = ? ORDER BY id DESC LIMIT ?', +id, Math.min(parseInt(cnt, 10) || 30, 100));
    if (!rows.length) return send(env, chat, 'Nothing logged for that id.');
    return sendLong(env, chat, rows.reverse().map((r) => `<b>${r.dir === 'in' ? '👤' : '🤖'} ${fmtLocal(env, r.ts)}</b>\n${esc(r.text)}`).join('\n\n'));
  },
  async '/health'(env, chat) { // the daily self-check, now: live flight fares, the file archive, Gemini
    await send(env, chat, 'Checking: live flights, the archive and Gemini (about 15 seconds)…');
    const r = await healthCheck(env);
    await logEvent(env, 'admin', 'health', null, JSON.stringify(r).slice(0, 6000));
    const lines = Object.entries(r.checks).map(([name, c]) => {
      if (c.error) return `❌ <b>${esc(name)}</b>\n${esc(c.error)}`;
      const v = c.result;
      if (typeof v === 'string') return `✅ <b>${esc(name)}</b> · ${esc(v)}`;
      if (!v.options.length) return `⚠️ <b>${esc(name)}</b> · the request worked, but Aviasales has no fares for these dates right now (its data comes from recent searches; not a fault of the bot)`;
      return `✅ <b>${esc(name)}</b> · ${v.fares} fares, ${v.options.length} options${v.note ? `\n<i>${esc(v.note.replace(/<[^>]+>/g, ''))}</i>` : ''}\n${v.options.map((o) => '• ' + esc(o.split(' | ').slice(0, 5).join(' | '))).join('\n')}`;
    });
    return sendLong(env, chat, `${r.ok ? '✅ <b>All checks passed</b>' : '❌ <b>Something is wrong</b>'}\n\n${lines.join('\n\n')}`);
  },
  async '/now'(env, chat) {
    // Makes every waiting mock-agent job due now, so you do not have to wait.
    await run(env, 'UPDATE jobs SET due_at = ? WHERE done_at IS NULL', Date.now() - 1);
    return send(env, chat, 'Pending agent replies will arrive within a minute.');
  },
};

// ======================= buttons =======================

export async function handleCallback(env, cq) {
  const uid = cq.from.id, chat = cq.message?.chat.id, data = cq.data || '';
  const answer = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text } : {}) }).catch(() => {});
  // Resolves true if the buttons were removed now, false if they were already gone (a second tap).
  // (In a rich message the buttons are part of the message: it is sent again without its callback buttons.)
  const richBlocks = cq.message?.rich_message?.blocks;
  const dropKeyboard = () => (richBlocks
    ? (R.richButtons(richBlocks).some((b) => b.callback_data) ? tg(env, 'editMessageText', { chat_id: chat, message_id: cq.message.message_id, rich_message: { blocks: R.withoutButtons(richBlocks) } }) : Promise.reject(new Error('message is not modified')))
    : tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }))
    .then(() => true, (e) => !/message is not modified|message to edit not found/i.test(String(e?.message)));
  const { lang, L } = await strings(env, uid);
  if (['ma', 'mx', 'mr'].includes(data.split(':')[0])) { // the owner's access buttons
    if (!isMaintainer(env, uid)) return answer(L.notAllowed);
    return memberButton(env, data, chat, answer, dropKeyboard);
  }
  if (!isOwner(env, uid)) return answer(L.notAllowed);

  const [a, idStr, argStr, verStr] = data.split(':');
  const label = [...(cq.message?.reply_markup?.inline_keyboard || []).flat(), ...R.richButtons(richBlocks)].find((b) => b.callback_data === data)?.text;
  await logChat(env, uid, 'in', `[tapped: ${label || data}]`);
  if (a === 'lg') { await answer(); await dropKeyboard(); return chooseLanguage(env, uid, chat, idStr); }
  if (a === 'go') { await answer(); return idStr === 's' ? secMenu(env, uid, chat, L, lang) : tripsMenu(env, uid, chat, L, lang); } // the section buttons in the welcome
  if (a === 'nt') { await answer(); return send(env, chat, L.whereWhenVoice); }
  if (a === 'mt') { await answer(); return myTrips(env, L, lang, uid, chat); }
  if (a === 'st') { await answer(); const t = await activeTrip(env, uid); return t ? sendStatus(env, chat, L, lang, t) : send(env, chat, L.noTrip); }
  if (a === 'doc') {
    const d = await one(env, 'SELECT d.* FROM documents d JOIN trips t ON t.id = d.trip_id WHERE d.id = ? AND t.owner_id = ?', +idStr, uid);
    await answer(d ? undefined : L.staleBtn);
    return d && tg(env, 'sendDocument', { chat_id: chat, document: d.file_id, caption: d.name });
  }
  if (await handleSecCallback(env, { a, id: idStr, arg: argStr, uid, chat, L, lang, answer, dropKeyboard })) return;

  // My trips: a trip's card and what can be done from it
  if (['tv', 'ov', 'td', 'aw', 'tc', 'tf', 'tx', 'bk', 'bl', 'rc', 'sr', 'tz', 'dc', 'dco'].includes(a)) {
    const t = await getTrip(env, +idStr);
    if (!t || t.owner_id !== uid) return answer(L.staleBtn);
    await answer();
    switch (a) {
      case 'tv': return tripCard(env, chat, L, lang, t);
      case 'ov': return t.status === 'offers' ? offersMessage(env, t, L, lang) : tripCard(env, chat, L, lang, t);
      case 'td': {
        const docs = await all(env, 'SELECT * FROM documents WHERE trip_id = ? ORDER BY id', t.id);
        if (!docs.length) return send(env, chat, L.noDocs);
        for (const d of docs) await tg(env, 'sendDocument', { chat_id: chat, document: d.file_id, caption: d.name });
        return;
      }
      case 'aw':
        if (!WITH_AGENT.includes(t.status)) return send(env, chat, L.staleBtn);
        await setMode(env, uid, 'agent', t.id);
        return send(env, chat, L.agentAsk);
      case 'tc': return tgUpload(env, 'sendDocument', { chat_id: chat, caption: L.icsCaption }, 'document', `${t.code}.ics`, tripIcs(t, t.offers[t.chosen], L), 'text/calendar');
      case 'tf': await setMode(env, uid, 'flight_time', t.id); return send(env, chat, L.flightTimeAsk);
      case 'tx': return OPEN.includes(t.status) ? askCancel(env, t) : send(env, chat, L.staleBtn);
      case 'bk': if (t.status !== 'chosen') return send(env, chat, L.staleBtn); await dropKeyboard(); return finishBooking(env, t, 'search');
      case 'bl': return t.chosen != null ? bookingLinks(env, t, L) : send(env, chat, L.staleBtn);
      case 'rc': // pick another option
        if (t.status !== 'chosen') return send(env, chat, L.staleBtn);
        t.chosen = null; await setStatus(env, t, 'offers', 'owner'); return offersMessage(env, t, L, lang);
      case 'sr': return ['sent', 'offers'].includes(t.status) ? otherOptions(env, t) : send(env, chat, L.staleBtn);
      case 'dco': return ['collecting', 'draft'].includes(t.status) ? send(env, chat, L.cityTypeAsk) : send(env, chat, L.staleBtn);
      case 'dc': { // a city for a country-level request
        const c = (t.fields.city_options || [])[+argStr];
        if (!c || !['collecting', 'draft'].includes(t.status)) return send(env, chat, L.staleBtn);
        await dropKeyboard();
        Object.assign(t.fields, { destination: c.name, destination_kind: 'city', destination_iata: /^[A-Z]{3}$/.test(c.iata) ? c.iata : null });
        delete t.fields.city_options; delete t.fields.destination_en; delete t.fields.area_en; delete t.fields.destination_unknown;
        await logEvent(env, 'owner', 'city_chosen', t.id, c.name);
        return showRequest(env, chat, t, modeL(env, L), lang);
      }
      case 'tz': return ['booked', 'chosen'].includes(t.status) ? finishTrip(env, t, L, chat) : send(env, chat, L.staleBtn);
    }
  }

  const t = await getTrip(env, +idStr);
  const need = { ap: 'draft', ed: 'draft', ch: 'offers', ot: 'offers' }[a];
  if (!t || t.owner_id !== uid || (need && t.status !== need) || (a === 'ch' && verStr != null && verStr !== offersVer(t)) || (['cy', 'cn'].includes(a) && !['collecting', ...WITH_AGENT, 'draft'].includes(t.status))) {
    await answer(L.staleBtn);
    return dropKeyboard();
  }
  await answer();
  await dropKeyboard();
  switch (a) {
    case 'ap': return approve(env, t);
    case 'ed':
      await setStatus(env, t, 'collecting', 'owner');
      return send(env, chat, L.editWhat);
    case 'cx': case 'cy': return ['collecting', 'draft'].includes(t.status) || a === 'cy' ? cancelTrip(env, t, 'owner') : askCancel(env, t);
    case 'cn': return send(env, chat, L.nothingChanged);
    case 'ch': return choose(env, t, +argStr);
    case 'ot': return otherOptions(env, t);
  }
}

// ======================= transitions =======================

async function approve(env, t) {
  const { lang, L } = await strings(env, t.owner_id);
  t.sent_at = Date.now();
  t.due_at = t.sent_at + (Number(env.AGENT_SLA_MIN) || 240) * MIN;
  t.sla_reminded = 0; t.clarify_asked = 0; t.agent_texts = []; t.offers = [];
  delete t.fields.shown; delete t.fields.shown_min; // a fresh search: nothing has been shown yet
  await setStatus(env, t, 'sent', 'owner');
  await openAgentThread(env, t);
  await toAgent(env, t, templateText(env, t), 'request');
  return send(env, t.owner_id, isSearch(env) ? L.searching : L.sentToAgent(fmtLocal(env, t.due_at, lang)));
}

async function choose(env, t, i) {
  const { L } = await strings(env, t.owner_id);
  const A = AL(env);
  const o = t.offers[i];
  if (!o) return send(env, t.owner_id, L.optionGone);
  t.chosen = i;
  await setStatus(env, t, 'chosen', 'owner');
  if (isSearch(env)) return bookingLinks(env, t, L, true); // he books himself through the links
  await toAgent(env, t, A.chose(o.label, money(o, agentLang(env))), 'choice');

  const trav = await one(env, 'SELECT passport_enc FROM travelers WHERE telegram_id = ?', t.owner_id);
  if (trav?.passport_enc) {
    const passport = await decrypt(env, trav.passport_enc);
    await logEvent(env, 'bot', 'passport_released_to_agent', t.id);
    await toAgent(env, t, `${A.passport(t.code)}\n${passport}`, 'passport');
  } else {
    await toAgent(env, t, A.noPassport(t.code), 'ack');
    await send(env, t.owner_id, L.noPassport);
  }
  return send(env, t.owner_id, L.booking(esc(o.label)));
}

// note: a new wish from him (search mode), e.g. "arzonroq variant topib ber".
async function otherOptions(env, t, note = null) {
  const { L } = await strings(env, t.owner_id);
  const previous = t.offers.map((o) => [o.airline, o.outbound, o.hotel].filter(Boolean).join(', ')).join(' | ');
  t.offers = []; t.agent_texts = []; t.clarify_asked = 0; t.recommended = null; t.reason = null;
  t.sent_at = Date.now(); t.due_at = t.sent_at + (Number(env.AGENT_SLA_MIN) || 240) * MIN; t.sla_reminded = 0;
  if (note) t.fields.notes = [t.fields.notes, note].filter(Boolean).join('; ');
  await setStatus(env, t, 'sent', 'owner');
  if (isSearch(env)) {
    await logEvent(env, 'owner', 'search_again', t.id, note || '');
    await queueSearch(env, t, { previous: note ? null : previous, note });
    return send(env, t.owner_id, L.searchingAgain);
  }
  await toAgent(env, t, `${AL(env).other(t.code)}\n\n${templateText(env, t)}`, 'other');
  return send(env, t.owner_id, L.askedOther);
}

async function askCancel(env, t) {
  const { lang, L } = await strings(env, t.owner_id);
  const o = t.chosen != null ? t.offers[t.chosen] : null;
  let txt = L.cancelQ(t.code, esc(t.fields.destination || '?'));
  if (o && ['chosen', 'booked'].includes(t.status)) txt += '\n' + L.cancelTerms(esc(o.label), esc(refundWord(o.refund, lang)) + (o.refund_note ? ` (${esc(o.refund_note)})` : ''));
  return send(env, t.owner_id, txt, kb([[[L.btnYesCancel, `cy:${t.id}`], [L.btnKeep, `cn:${t.id}`]]]));
}

async function cancelTrip(env, t, actor) {
  const { L } = await strings(env, t.owner_id);
  const withAgent = WITH_AGENT.includes(t.status);
  await setStatus(env, t, 'cancelled', actor);
  await run(env, 'UPDATE jobs SET done_at = ? WHERE trip_id = ? AND done_at IS NULL', Date.now(), t.id);
  if (withAgent) await toAgent(env, t, AL(env).cancel(t.code), 'cancel');
  return send(env, t.owner_id, L.cancelled(t.code, withAgent && !isSearch(env))); // "I told the agent" only if there is one
}

// The trip took place (or he is on it) and he wants no more reminders: close it as done.
async function finishTrip(env, t, L, chat) {
  await run(env, 'DELETE FROM reminders WHERE trip_id = ? AND sent_at IS NULL', t.id);
  await run(env, 'UPDATE jobs SET done_at = ? WHERE trip_id = ? AND done_at IS NULL', Date.now(), t.id);
  await setStatus(env, t, 'done', 'owner');
  return send(env, chat, L.tripFinished(t.code, esc(t.fields.destination || '')));
}

// ======================= agent side =======================

// Real agent group (AGENT_MODE=group): find which trip the message is about.
export async function handleAgentMessage(env, msg) {
  let t = null;
  if (msg.message_thread_id) t = await getTripByThread(env, msg.message_thread_id);
  if (!t) {
    const row = await one(env, `SELECT id FROM trips WHERE status IN ('sent','offers','chosen','booked') ORDER BY updated_at DESC LIMIT 1`);
    t = row && (await getTrip(env, row.id));
  }
  if (!t) return;
  const text = (msg.text || msg.caption || '').trim();

  if (msg.document || msg.photo?.length) {
    if (['chosen', 'booked'].includes(t.status)) {
      const d = msg.document || msg.photo[msg.photo.length - 1];
      return handleAgentDocs(env, t, [{ name: msg.document?.file_name || 'photo.jpg', file_id: d.file_id }], text);
    }
    let media = [];
    try { const u = AL(env).unreadable; media = await mediaOf(env, msg, { tooLarge: u, cantReadFile: () => u, emptyFile: () => u }); } catch (e) { return send(env, env.AGENT_CHAT_ID, e.userText || AL(env).unreadable); }
    return handleAgentText(env, t, text, media);
  }
  if (text) return handleAgentText(env, t, text, []);
}

async function getTripByThread(env, threadId) {
  const row = await one(env, 'SELECT id FROM trips WHERE agent_thread_id = ? ORDER BY id DESC LIMIT 1', threadId);
  return row && getTrip(env, row.id);
}

// Used by both the real group and the mock agent.
// The trip in the database is no longer the one this copy was read from: he cancelled, booked, or asked for a new
// search while this one ran. The result is outdated; drop it.
async function outdated(env, t) {
  const cur = await one(env, 'SELECT status, sent_at FROM trips WHERE id = ?', t.id);
  return !cur || cur.status !== t.status || (cur.sent_at ?? null) !== (t.sent_at ?? null);
}

// Search mode with the Aviasales data: show the options built from real fares (search.js / aviasales.buildOptions).
export async function showSearchResults(env, t, res, hotels, wantsHotel) {
  if (await outdated(env, t)) throw new StaleTrip(`${t.code}: search results dropped, trip changed meanwhile`);
  const { lang, L } = await strings(env, t.owner_id);
  t.offers = res.offers; t.recommended = res.offers.length > 1 ? res.recommended : null; t.reason = res.offers.length > 1 ? res.why : null;
  t.fields.offers_note = res.note; t.fields.hotels = hotels; t.fields.hotel_hint = !hotels && wantsHotel ? 1 : 0;
  t.agent_texts = []; t.offers_at = Date.now(); t.nudged_offers = 0;
  await setStatus(env, t, 'offers', 'bot');
  return offersMessage(env, t, L, lang);
}

// Nothing on Aviasales for his dates: say so plainly (no invented flights), with a live search and a way to change the dates.
export async function searchNotFound(env, t) {
  if (await outdated(env, t)) throw new StaleTrip(`${t.code}: not-found dropped, trip changed meanwhile`);
  const { lang, L } = await strings(env, t.owner_id);
  t.nudged = 1; t.draft_at = Date.now();
  await setStatus(env, t, 'draft', 'bot');
  const f = t.fields, url = aviasalesUrl(env, f);
  const when = isDate(f.date_from) ? dshort(f.date_from, lang) + (isDate(f.date_to) && !f.one_way ? ` – ${dshort(f.date_to, lang)}` : '') : (f.date_flex || '');
  return send(env, t.owner_id, L.noFaresFound(route(L, t), esc(when)), kb([...(url ? [[[L.btnLiveSearch, url]]] : []), [[L.btnChangeDates, `ed:${t.id}`]]]));
}

export async function handleAgentText(env, t, text, media) {
  if (await outdated(env, t)) throw new StaleTrip(`${t.code}: agent/search result dropped, trip changed meanwhile`);
  const { lang, L } = await strings(env, t.owner_id);
  await logEvent(env, 'agent', 'message', t.id, text || '(file)');
  if (['chosen', 'booked'].includes(t.status)) {
    if (text) await sendLong(env, t.owner_id, `<b>${L.agentMsg}</b> · ${t.code}\n${esc(text)}`);
    return;
  }
  if (!['sent', 'offers'].includes(t.status)) return;

  if (text) t.agent_texts.push(text);
  if (!(await saveTrip(env, t, t.status))) throw new StaleTrip();

  let r;
  try { r = await parseOffers(env, t.fields, t.agent_texts, media, lang); }
  catch (e) {
    if (isSearch(env)) throw e; // the search retries, then offers a retry button
    await reportError(env, e, 'parseOffers'); return sendLong(env, t.owner_id, `${L.agentUnreadable(t.code)}\n${esc(text || L.file)}`);
  }

  // The same flight with the same hotel twice is one option (Gemini sometimes pads the list).
  const sameKey = (o) => [o.airline, o.outbound_datetime || o.outbound, o.date_back, o.return, o.hotel].map((x) => String(x || '').toLowerCase().replace(/\s+/g, '')).join('|');
  const kept = [];
  (Array.isArray(r.offers) ? r.offers : []).forEach((o, i) => { if (!kept.some((k) => sameKey(k.o) === sameKey(o))) kept.push({ o, i }); });
  const offers = kept.slice(0, 5).map((k) => k.o);
  if (offers.length < (r.offers || []).length) offers.forEach((o, i) => { o.label = L.optionLabel(i + 1); }); // no gaps after removing one
  if (Number.isInteger(r.recommended)) r.recommended = kept.slice(0, 5).findIndex((k) => k.i === r.recommended);
  if (!offers.length) {
    if (isSearch(env)) throw new Error('search found no usable options');
    return sendLong(env, t.owner_id, `<b>${L.agentWrote}</b> · ${t.code}\n${esc(text || L.file)}`);
  }
  if (media.length) t.agent_texts.push('[Options read from the agent’s attachment] ' + JSON.stringify(offers));
  t.offers = offers;
  for (const k of ['origin_en', 'destination_en', 'area_en']) if (r[k]) t.fields[k] = r[k]; // for search links
  for (const k of ['origin_iata', 'destination_iata']) if (!t.fields[k] && /^[A-Z]{3}$/.test(r[k] || '')) t.fields[k] = r[k];
  for (const o of offers) { // only the flight and hotel prices given: the total is flight + hotel × nights
    if (o.total_price == null && o.flight_price != null) {
      const n = nights(o.date_out || t.fields.date_from, o.date_back || t.fields.date_to);
      o.total_price = Math.round(o.flight_price + (o.hotel_price_night != null && n ? o.hotel_price_night * n : 0));
    }
  }
  t.recommended = offers.length > 1 && Number.isInteger(r.recommended) && offers[r.recommended] ? r.recommended : null;
  t.reason = r.reason || null;
  t.fields.offers_note = r.note || null;

  const A = AL(env);
  const gaps = [];
  offers.forEach((o) => {
    const g = [];
    if (o.total_price == null) g.push(A.gap.price);
    if (!o.outbound) g.push(A.gap.times);
    if (!o.refund || o.refund === 'unknown') g.push(A.gap.terms);
    if (g.length) gaps.push(`${o.label}: ${g.join(', ')}`);
  });
  if (gaps.length && !t.clarify_asked && !isSearch(env)) {
    t.clarify_asked = 1;
    await saveTrip(env, t);
    await toAgent(env, t, `${A.clarify}\n${gaps.join('\n')}`, 'clarify');
    return send(env, t.owner_id, L.offersPending(esc(t.fields.destination), offers.length));
  }

  if (await outdated(env, t)) throw new StaleTrip(`${t.code}: options dropped, trip changed during parsing`);
  t.offers_at = Date.now(); t.nudged_offers = 0;
  if (t.status !== 'offers') await setStatus(env, t, 'offers', 'agent');
  else if (!(await saveTrip(env, t, 'offers'))) throw new StaleTrip();
  return offersMessage(env, t, L, lang);
}

// docs: [{ name, file_id }] from a real agent, or [{ name, bytes, mime }] from the mock agent.
export async function handleAgentDocs(env, t, docs, caption = '') {
  if (!['chosen', 'booked'].includes(t.status)) return;
  const { lang, L } = await strings(env, t.owner_id);
  for (const d of docs) {
    const m = d.file_id
      ? await tg(env, 'sendDocument', { chat_id: t.owner_id, document: d.file_id, caption: d.name })
      : await tgUpload(env, 'sendDocument', { chat_id: t.owner_id, caption: d.name }, 'document', d.name, d.bytes, d.mime);
    const fid = m.document?.file_id || m.photo?.[m.photo.length - 1]?.file_id || d.file_id;
    await run(env, 'INSERT INTO documents (trip_id, name, file_id, created_at) VALUES (?, ?, ?, ?)', t.id, d.name, fid, Date.now());
  }
  await logEvent(env, 'agent', 'documents', t.id, docs.map((d) => d.name).join(', '));
  if (caption) await send(env, t.owner_id, `<b>${L.fromAgent}:</b> ${esc(caption)}`);
  if (t.status === 'booked') return;
  await finishBooking(env, t);
  await toAgent(env, t, AL(env).ack, 'ack');
}

// Search mode: the booking links of the chosen option, and "I booked it".
async function bookingLinks(env, t, L, justChosen = false) {
  const o = t.offers[t.chosen] || {};
  const rows = optionLinks(env, L, t, o).map(([name, u]) => [[`🔗 ${name}`, u]]);
  if (t.status === 'chosen') rows.push([[L.btnBooked, `bk:${t.id}`]], [[L.btnPickOther, `rc:${t.id}`]]);
  return send(env, t.owner_id, `${justChosen ? L.chosenSearch(esc(o.label)) : `<b>${esc(o.label)}</b> · ${t.code}`}\n${L.bookHint}`, kb(rows));
}

// The trip is booked: flight reminders, the summary and the calendar file.
// source: 'agent' (the agent's documents), 'search' (he tapped "booked"; times come from the search), 'ticket' (read from his ticket)
async function finishBooking(env, t, source = 'agent') {
  const { lang, L } = await strings(env, t.owner_id);
  const o = t.offers[t.chosen] || {};
  // The booked option's dates are the trip's dates (flexible dates, or a search that found the nearest day).
  const outDay = isDateTime(o.outbound_datetime) ? o.outbound_datetime.slice(0, 10) : o.date_out;
  if (isDate(outDay)) t.fields.date_from = outDay;
  if (isDate(o.date_back) && !t.fields.one_way && o.date_back >= (t.fields.date_from || '')) t.fields.date_to = o.date_back;
  if (isDate(t.fields.date_from)) { delete t.fields.date_flex; delete t.fields.window_from; delete t.fields.window_to; }
  t.flight_at = zonedToUtc(env, o.outbound_datetime, o.out_tz) ?? null;
  t.done_at = doneAt(env, t);
  await setStatus(env, t, 'booked', 'agent');
  await run(env, 'DELETE FROM reminders WHERE trip_id = ? AND sent_at IS NULL', t.id);
  await run(env, 'UPDATE jobs SET done_at = ? WHERE trip_id = ? AND done_at IS NULL', Date.now(), t.id); // no search after booking
  await scheduleFlightReminders(env, t);
  const timeHint = source === 'search' && t.flight_at ? `\n\n${L.checkTimeHint}` : '';
  await sendBooked(env, t.owner_id, L, lang, t, '', timeHint, kb([[[t.flight_at ? L.btnChangeTime : L.btnFlightTime, `tf:${t.id}`]]]));
  await tgUpload(env, 'sendDocument', { chat_id: t.owner_id, caption: L.icsCaption }, 'document', `${t.code}.ics`, tripIcs(t, o, L), 'text/calendar')
    .catch((e) => reportError(env, e, 'send ics'));
}

// ======================= access: the owner approves new people =======================

// An invited username writes for the first time: give access, tell the owner. Returns true if they were invited.
export async function acceptInvite(env, from) {
  if (!from.username) return false;
  const inv = await one(env, 'SELECT username FROM invites WHERE username = ? COLLATE NOCASE', from.username);
  if (!inv) return false;
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || null;
  await run(env, 'INSERT OR REPLACE INTO members (telegram_id, username, name, added_at) VALUES (?, ?, ?, ?)', Number(from.id), from.username, name, Date.now());
  await run(env, 'DELETE FROM invites WHERE username = ? COLLATE NOCASE', from.username);
  await logEvent(env, 'bot', 'member_added', null, `${from.id} @${from.username} (invite)`);
  await loadMembers(env);
  if (env.OWNER_ID) await send(env, env.OWNER_ID, `✅ ${esc(name || '')} @${esc(from.username)} (ID <code>${from.id}</code>) joined with your invite and can use the bot now.`).catch(() => {});
  return true;
}

// Someone not on the list wrote to the bot: tell the owner (once a day per person), with a "Give access" button.
export async function notifyStranger(env, from) {
  if (!env.OWNER_ID || String(from.id) === String(env.OWNER_ID)) return;
  if (await one(env, `SELECT 1 FROM events WHERE action = 'stranger' AND detail LIKE ? AND ts > ?`, `{"id":${Number(from.id)},%`, Date.now() - DAY)) return;
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ');
  await logEvent(env, 'bot', 'stranger', null, { id: Number(from.id), username: from.username || null, name: name || null });
  await send(env, env.OWNER_ID, `👤 New person wrote to the bot: <b>${esc(name || '?')}</b>${from.username ? ' @' + esc(from.username) : ''} (ID <code>${from.id}</code>).\nGive them access to the assistant?`,
    kb([[['✅ Give access', `ma:${from.id}`], ['Ignore', `mx:${from.id}`]]]));
}

async function memberButton(env, data, chat, answer, dropKeyboard) {
  const [a, idStr] = data.split(':');
  const id = Number(idStr);
  if (a === 'mx') { await answer('Ignored'); return dropKeyboard(); }
  if (a === 'mr') {
    await run(env, 'DELETE FROM members WHERE telegram_id = ?', id);
    await logEvent(env, 'owner', 'member_removed', null, String(id));
    await loadMembers(env);
    await answer('Removed');
    return send(env, chat, `🗑 ${id} can no longer use the bot.`);
  }
  // ma: give access
  if (isUser(env, id)) { await answer('Already has access'); return dropKeyboard(); }
  const ev = await one(env, `SELECT detail FROM events WHERE action = 'stranger' AND detail LIKE ? ORDER BY id DESC LIMIT 1`, `{"id":${id},%`);
  const who = ev ? JSON.parse(ev.detail) : {};
  await run(env, 'INSERT OR REPLACE INTO members (telegram_id, username, name, added_at) VALUES (?, ?, ?, ?)', id, who.username || null, who.name || null, Date.now());
  await logEvent(env, 'owner', 'member_added', null, String(id));
  await loadMembers(env);
  await answer('Access given');
  await dropKeyboard();
  await send(env, chat, `✅ ${esc(who.name || String(id))}${who.username ? ' @' + esc(who.username) : ''} can use the bot now. /users to see everyone.`);
  return askLanguage(env, id).catch((e) => reportError(env, e, 'welcome new member')); // their first screen: pick a language
}

// ======================= tickets =======================

const isDateTime = (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s || '');

// A ticket's legs: outbound, and the return if it comes back to where it started. With connections
// (TAS-IST-LHR-IST-TAS) the return starts after the longest gap between legs, i.e. the stay.
function ticketLegs(fl) {
  const first = fl[0], last = fl.at(-1);
  if (fl.length < 2 || !last.to_iata || last.to_iata !== first.from_iata) return { out: fl, back: null };
  let split = fl.length - 1, gap = -1;
  for (let i = 1; i < fl.length; i++) {
    const g = Date.parse(fl[i].departure_local.slice(0, 16)) - Date.parse((isDateTime(fl[i - 1].arrival_local) ? fl[i - 1].arrival_local : fl[i - 1].departure_local).slice(0, 16));
    if (g > gap) { gap = g; split = i; }
  }
  return { out: fl.slice(0, split), back: fl[split] };
}

// The trip a ticket belongs to: among his open trips, the one with its destination or dates; none if it clearly
// matches none of them (booked elsewhere); the newest if nothing can be compared.
async function tripForTicket(env, uid, fl) {
  const trips = [];
  for (const r of await all(env, `SELECT id FROM trips WHERE owner_id = ? AND status IN ('chosen', 'booked', 'offers', 'sent') ORDER BY id DESC`, uid)) trips.push(await getTrip(env, r.id));
  if (!fl.length) return trips[0] || null;
  const day = fl[0].departure_local.slice(0, 10), iatas = fl.map((x) => x.to_iata).filter(Boolean);
  const near = (d) => isDate(d) && Math.abs(Date.parse(d) - Date.parse(day)) <= 3 * DAY;
  let best = null, bestScore = 0, comparable = 0;
  for (const t of trips) {
    const f = t.fields;
    // Dates decide (a second trip to the same city is another trip); the destination helps when there are no dates.
    let score = 0, known = false, datesOk = null;
    const dates = [f.date_from, ...t.offers.map((o) => o.date_out)].filter(isDate);
    if (dates.length) datesOk = dates.some(near);
    else if (isDate(f.window_from)) datesOk = day >= addDaysISO(f.window_from, -3) && day <= addDaysISO(f.window_to || f.window_from, 3);
    if (datesOk != null) { known = true; score += datesOk ? 2 : -10; }
    if (f.destination_iata) { known = true; if (iatas.includes(f.destination_iata)) score += 1; }
    if (known) comparable++;
    if (score > bestScore) { best = t; bestScore = score; }
  }
  if (best) return best;
  return trips.length && comparable === trips.length ? null : trips[0] || null;
}

// A ticket for a trip the bot does not know (booked elsewhere): create the trip from it.
async function tripFromTicket(env, uid, tk, L) {
  const fl = tk.flights.filter((x) => isDateTime(x.departure_local));
  const first = fl[0], { out: outLegs, back } = ticketLegs(fl), out = outLegs.at(-1);
  const t = await createTrip(env, uid);
  t.fields = {
    origin: first.from_city || L.origin, destination: out.to_city || out.to_iata || first.to_city || first.to_iata || '?', origin_iata: first.from_iata || null, destination_iata: out.to_iata || null,
    date_from: first.departure_local.slice(0, 10), date_to: back ? back.departure_local.slice(0, 10) : null, one_way: !back, travelers: 1, notes: tk.booking_ref ? `Bron: ${tk.booking_ref}` : null,
  };
  t.offers = [{ label: first.flight_number || first.airline || L.ticketWord, airline: [first.airline, first.flight_number].filter(Boolean).join(' '), refund: 'unknown' }];
  t.chosen = 0;
  await setStatus(env, t, 'chosen', 'owner');
  await logEvent(env, 'owner', 'trip_from_ticket', t.id);
  return t;
}

// Use the ticket's real flights for the booking: departure time, reminders, return date; then confirm.
async function applyTicket(env, t, tk, L, lang, chat) {
  const fl = (tk?.is_ticket && tk.flights || []).filter((x) => isDateTime(x.departure_local));
  if (!fl.length) {
    await send(env, chat, `${L.docSaved(t.code)}\n${L.ticketNoTime}`, kb([[[L.btnFlightTime, `tf:${t.id}`]]]));
    return t.status === 'chosen' ? finishBooking(env, t, 'search') : undefined;
  }
  const first = fl[0], { back } = ticketLegs(fl);
  if (t.chosen == null || !t.offers[t.chosen]) { // he booked something else than the options: take the ticket as the choice
    t.offers.push({ label: first.flight_number || first.airline || L.ticketWord, airline: first.airline, refund: 'unknown' });
    t.chosen = t.offers.length - 1;
  }
  const o = t.offers[t.chosen];
  o.outbound_datetime = first.departure_local.slice(0, 16); o.out_tz = first.departure_tz || null;
  o.outbound = `${first.departure_local.slice(11, 16)}${isDateTime(first.arrival_local) ? ' → ' + first.arrival_local.slice(11, 16) : ''}`;
  o.airline = [first.airline, first.flight_number].filter(Boolean).join(' ') || o.airline;
  o.date_out = first.departure_local.slice(0, 10);
  if (back) {
    o.date_back = back.departure_local.slice(0, 10); o.return = `${dshort(o.date_back, lang)} ${back.departure_local.slice(11, 16)}`; t.fields.date_to = o.date_back;
    o.return_datetime = back.departure_local.slice(0, 16); o.return_tz = back.departure_tz || null;
  }
  t.fields.date_from = o.date_out;
  const line = L.ticketRead(esc(first.flight_number || first.airline || ''), fmtLocal(env, localToUtc(env, o.outbound_datetime), lang));
  if (t.status === 'booked') { // already booked: correct the time and the reminders
    t.flight_at = zonedToUtc(env, o.outbound_datetime, o.out_tz);
    t.done_at = doneAt(env, t);
    await saveTrip(env, t);
    await run(env, 'DELETE FROM reminders WHERE trip_id = ? AND sent_at IS NULL', t.id);
    await scheduleFlightReminders(env, t);
    return send(env, chat, line);
  }
  await saveTrip(env, t);
  await send(env, chat, line);
  return finishBooking(env, t, 'ticket');
}

// ======================= scheduled checks (cron) =======================

export async function runChecks(env) {
  const now = Date.now();
  const nudge = (Number(env.NUDGE_MIN) || 120) * MIN;

  for (const r of await all(env, `SELECT id FROM trips WHERE status = 'draft' AND nudged = 0 AND draft_at <= ?`, now - nudge)) {
    const t = await getTrip(env, r.id); t.nudged = 1; await saveTrip(env, t);
    const L = modeL(env, (await strings(env, t.owner_id)).L);
    await logEvent(env, 'cron', 'nudge_draft', t.id);
    await send(env, t.owner_id, L.nudgeDraft(esc(t.fields.destination), t.code), kb([[[L.btnApproveShort, `ap:${t.id}`]]]));
  }

  for (const r of isSearch(env) ? [] : await all(env, `SELECT id FROM trips WHERE status = 'sent' AND sla_reminded = 0 AND due_at <= ?`, now)) {
    const t = await getTrip(env, r.id); t.sla_reminded = 1; await saveTrip(env, t);
    const { L } = await strings(env, t.owner_id);
    await logEvent(env, 'cron', 'agent_late', t.id);
    await toAgent(env, t, AL(env).sla(t.code, fmtLocal(env, t.sent_at, agentLang(env))), 'sla');
    await send(env, t.owner_id, L.agentLate(t.code));
  }

  // Search mode: a search that ended without results or a message (its cron run was cut off) is never silent:
  // after 6 minutes with no search queued, he gets the apology with a retry button.
  for (const r of isSearch(env) ? await all(env, `SELECT id, owner_id FROM trips t WHERE status = 'sent' AND sla_reminded = 0 AND sent_at <= ?
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.trip_id = t.id AND j.done_at IS NULL)`, now - 6 * MIN) : []) {
    if (!(await claim(env, 'UPDATE trips SET sla_reminded = 1 WHERE id = ? AND sla_reminded = 0', r.id))) continue;
    const { L } = await strings(env, r.owner_id);
    await logEvent(env, 'cron', 'search_lost', r.id);
    await send(env, r.owner_id, L.searchFailed, kb([[[L.btnRetrySearch, `sr:${r.id}`]]])).catch((e) => reportError(env, e, 'search watchdog'));
  }

  for (const r of await all(env, `SELECT id FROM trips WHERE status = 'offers' AND nudged_offers = 0 AND offers_at <= ?`, now - nudge)) {
    const t = await getTrip(env, r.id); t.nudged_offers = 1; await saveTrip(env, t);
    const { L } = await strings(env, t.owner_id);
    await logEvent(env, 'cron', 'nudge_offers', t.id);
    await send(env, t.owner_id, L.nudgeOffers(esc(t.fields.destination), t.code));
  }

  for (const rem of await all(env, `SELECT r.* FROM reminders r JOIN trips t ON t.id = r.trip_id WHERE r.sent_at IS NULL AND r.due_at <= ? AND t.status = 'booked'`, now)) {
    if (!(await claim(env, 'UPDATE reminders SET sent_at = ? WHERE id = ? AND sent_at IS NULL', now, rem.id))) continue;
    const t = await getTrip(env, rem.trip_id), o = t.offers[t.chosen] || {};
    if (rem.due_at < now - 6 * HOUR) continue; // far too late (the bot was down): an old reminder would only confuse
    const { L } = await strings(env, t.owner_id);
    const doc = await one(env, 'SELECT id FROM documents WHERE trip_id = ? ORDER BY id LIMIT 1', t.id);
    try {
      // Times as printed for the departure airport (local there); the return flight goes the other way.
    const isBack = rem.type.endsWith('_back');
    const way = isBack ? `${esc(t.fields.destination || '?')} → ${esc(t.fields.origin || L.origin)}` : route(L, t);
    const localTime = isBack ? (o.return_datetime || '').slice(11, 16) : (isDateTime(o.outbound_datetime) ? o.outbound_datetime.slice(11, 16) : hmLocal(env, t.flight_at));
    const info = isBack ? [o.airline, o.return].filter(Boolean).join(', ') : [o.airline, o.outbound].filter(Boolean).join(', ');
    await sendOrRelease(env, () => (rem.type.startsWith('checkin')
      ? send(env, t.owner_id, L.checkin(way, esc(info || localTime)), doc ? kb([[[L.btnTicket, `doc:${doc.id}`]]]) : {})
      : send(env, t.owner_id, L.leave(way, localTime))),
      () => run(env, 'UPDATE reminders SET sent_at = NULL WHERE id = ?', rem.id));
    } catch (e) { await reportError(env, e, 'flight reminder'); continue; }
    await logEvent(env, 'cron', 'reminder_' + rem.type, t.id);
  }

  // Requests whose dates have passed without a booking (still searching, choosing, or chosen but never booked) and that
  // nobody has touched for a day: close them quietly so they stop showing up. "Passed": the departure date, or the end
  // of a flexible window, was before yesterday.
  const yesterday = localISODate(env, now - DAY);
  // Also requests with no usable date that nobody touched for a while (3 days unfinished, 14 days unbooked).
  for (const r of await all(env, `SELECT id FROM trips WHERE (status IN ('collecting', 'draft', 'sent', 'offers', 'chosen')
      AND COALESCE(json_extract(fields, '$.date_from'), json_extract(fields, '$.window_to')) < ? AND updated_at < ?)
      OR (status IN ('collecting', 'draft') AND updated_at < ?) OR (status IN ('sent', 'offers', 'chosen') AND updated_at < ?)`, yesterday, now - DAY, now - 3 * DAY, now - 14 * DAY)) {
    try {
      const t = await getTrip(env, r.id);
      await setStatus(env, t, 'cancelled', 'cron');
      await run(env, 'UPDATE jobs SET done_at = ? WHERE trip_id = ? AND done_at IS NULL', now, t.id);
      await logEvent(env, 'cron', 'expired', t.id);
    } catch (e) { await reportError(env, e, 'expire trip'); }
  }

  for (const r of await all(env, `SELECT id FROM trips WHERE status = 'booked' AND done_at IS NOT NULL AND done_at <= ?`, now)) {
    try {
      const t = await getTrip(env, r.id);
      const { L } = await strings(env, t.owner_id);
      await setStatus(env, t, 'done', 'cron');
      await send(env, t.owner_id, L.welcomeBack(esc(t.fields.destination || ''), t.code));
    } catch (e) { await reportError(env, e, 'close trip'); }
  }

  // Watchdog: an owner message still unfinished after 2 minutes was cut off (time limit). Say so; alert the maintainer.
  for (const u of await all(env, 'SELECT * FROM updates WHERE chat_id IS NOT NULL AND done_at IS NULL AND apologized = 0 AND ts < ? AND ts > ?', now - 2 * MIN, now - DAY)) {
    await run(env, 'UPDATE updates SET apologized = 1 WHERE update_id = ?', u.update_id);
    const { L } = await strings(env, u.chat_id);
    await send(env, u.chat_id, L.sorryLost).catch(() => {});
    await reportError(env, new Error(`message not answered: update ${u.update_id} never finished (cut off by a time limit?)`), 'watchdog');
  }
  await run(env, 'DELETE FROM updates WHERE ts < ?', now - 2 * DAY);
}

export { mirror };
