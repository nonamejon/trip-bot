// End-to-end test of the trip bot with Telegram and Gemini faked and SQLite standing in for D1.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import worker from '../src/index.js';
import { tinyPdf } from '../src/files.js';
import { nextDue } from '../src/secretary.js';
import { aviasalesUrl, fetchFares } from '../src/aviasales.js';
import { checkTelegram } from './telegram-rules.mjs';
import { O } from '../src/i18n.js';
import { officeText } from '../src/office.js';
import { deflateRawSync } from 'node:zlib';
import { nodePng } from './png-node.mjs';
import { clean, drawable } from '../src/draw.js';

// ---------- fake clock ----------
let NOW = Date.UTC(2026, 10, 2, 4, 0); // 09:00 Tashkent
const realNow = Date.now;
Date.now = () => NOW;
const advance = (min) => { NOW += min * 60e3; };

// ---------- D1 shim ----------
const sqlite = new Database(':memory:');
sqlite.exec(fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const unblob = (row) => { if (row) for (const k in row) if (Buffer.isBuffer(row[k])) row[k] = [...row[k]]; return row; };
class Stmt {
  constructor(sql) { this.sql = sql; this.args = []; }
  bind(...a) { this.args = a.map((x) => (x instanceof Uint8Array ? Buffer.from(x) : x instanceof ArrayBuffer ? Buffer.from(new Uint8Array(x)) : x)); return this; }
  async first() { return unblob(sqlite.prepare(this.sql).get(...this.args)) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args).map(unblob) }; }
  async run() { const r = sqlite.prepare(this.sql).run(...this.args); return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }; }
}
const env = {
  DB: { prepare: (s) => new Stmt(s) },
  OWNER_ID: '111', ADMIN_ID: '222', AGENT_MODE: 'mock', SELF_CHECK: 'off', PICTURES: 'off', RICH: 'off', MOCK_MIRROR: 'true', MOCK_DELAY_MIN: '2',
  GEMINI_MODEL: 'gemini-4-hydrogen', AGENT_SLA_MIN: '240', NUDGE_MIN: '120', TZ_OFFSET_MIN: '300',
  TELEGRAM_TOKEN: 'TOKEN', GEMINI_API_KEY: 'KEY', WEBHOOK_SECRET: 'sec', PUBLIC_URL: 'https://bot.example', BRIEF_HOUR: '8',
  PASSPORT_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
};

// ---------- fake Telegram + Gemini ----------
const faresQueries = [];
const fixture = (name) => new Uint8Array(fs.readFileSync(new URL('./fixtures/' + name, import.meta.url)));
const fakeFiles = { DOCX1: fixture('plan.docx'), XLSX1: fixture('plan.xlsx'), PPTX1: fixture('plan.pptx'), BIG1: new Uint8Array(2500000).fill(7) };
let tgGone = false, lastGeminiText = '', faresDown = false, anyDateFares = false, cheapNear = false;
let dupOffers = false, ticketTz = false, parijReads = 0, parijBlind = false, ticketMisses = 0;
let lastGeminiMime = null, lastParsePrompt = '', lastSearchPrompt = '', failSearch = 0, lastFaresQuery = null;
let ticketDepart = '2026-11-12T09:15', ticketBack = '2026-11-15T21:05';
let msgId = 100, offersRound = 0, failNextGemini = false, richDown = false;
const sent = [];
const cleared = new Set();
const geminiCalls = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('generativelanguage.googleapis.com')) {
    if (failNextGemini && url.includes('gemini-4-hydrogen')) {
      failNextGemini = false; geminiCalls.push('503');
      return new Response('{"error":{"code":503,"message":"high demand"}}', { status: 503 });
    }
    const body = JSON.parse(init.body);
    const prompt = body.contents[0].parts[0].text;
    const hasMedia = body.contents[0].parts.length > 1;
    if (hasMedia) lastGeminiMime = body.contents[0].parts[1].inline_data.mime_type;
    if (hasMedia && lastGeminiMime === 'text/plain') lastGeminiText = Buffer.from(body.contents[0].parts[1].inline_data.data, 'base64').toString('utf8');
    let out;
    if (prompt.startsWith('Read the attached document')) {
      geminiCalls.push('parseTicket');
      out = ticketMisses-- > 0 ? { is_ticket: false, flights: [] } : { is_ticket: true, booking_ref: 'ABC123', flights: [
        { flight_number: 'TK 371', airline: 'Turkish Airlines', from_city: 'Toshkent', from_iata: 'TAS', to_city: 'Istanbul', to_iata: 'IST', departure_local: ticketDepart, arrival_local: ticketDepart.slice(0, 11) + '12:30' },
        { flight_number: 'TK 370', airline: 'Turkish Airlines', from_city: 'Istanbul', from_iata: 'IST', to_city: 'Toshkent', to_iata: 'TAS', departure_local: ticketBack, arrival_local: null, departure_tz: ticketTz ? 'Europe/Istanbul' : null },
      ] };
    } else if (prompt.startsWith('Use Google Search to find up to 3 real hotels')) {
      geminiCalls.push('hotels');
      out = '1. Grand Levent | 5 | Levent | 180\n- Sisli Park | 4 | Şişli | 120';
    } else if (prompt.startsWith('You are a travel agent in Tashkent searching')) {
      geminiCalls.push('search' + (body.tools ? '+google' : ''));
      lastSearchPrompt = prompt;
      if (failSearch > 0) { failSearch--; return new Response('{"error":{"code":400,"message":"search failed"}}', { status: 400 }); }
      out = 'SEARCHRESULT 1) Uzbekistan Airways HY271 ... https://www.uzairways.com 2) Turkish TK363 ... 3) Centrum Air C6301 ...';
    } else if (prompt.startsWith('You read calendars')) {
      geminiCalls.push('readCalendar' + (hasMedia ? '+media' : ''));
      out = { items: [
        { date: localISO(40), end_date: localISO(50), title: 'Germaniya safari' },
        { date: localISO(10), title: 'Kengash', time: '10:00', end_time: '12:00' },
        { date: localISO(10), title: 'Kengash', time: '10:00', end_time: '12:00' }, // read twice
        { date: localISO(20), title: null },
        { date: localISO(-3), title: 'Oʻtgan' },
        { date: '2027-02-30', title: 'not a date' },
      ], note: null };
    } else if (prompt.startsWith('You route messages')) {
      geminiCalls.push('route' + (hasMedia ? '+audio' : ''));
      out = fakeRoute(prompt, hasMedia);
    } else if (prompt.startsWith('Translate for a busy executive')) {
      geminiCalls.push('translate' + (hasMedia ? '+media' : ''));
      out = { source_lang: 'uz', target_lang: prompt.includes('"ru"') ? 'ru' : 'en', translation: 'Уважаемые партнёры, встречу переносим на понедельник.' };
    } else if (prompt.includes('Draft the letter he asks for')) {
      geminiCalls.push('writeLetter');
      out = { subject: 'Viza arizasini koʻrib chiqishni tezlashtirish haqida', body: 'Hurmatli janoblar,\n\nIltimos, [sana] kuni topshirilgan viza arizamni tezroq koʻrib chiqishingizni soʻrayman.\n\nHurmat bilan,\nAzizbek', lang: 'uz' };
    } else if (prompt.includes('Here is a letter you drafted')) {
      geminiCalls.push('reviseLetter');
      out = { subject: 'Viza arizasi', body: 'Hurmatli janoblar, arizamni tezlashtirishingizni soʻrayman. Hurmat bilan, Azizbek', lang: prompt.includes('into English') ? 'en' : 'uz' };
    } else if (prompt.includes('Read the date and time in this message')) {
      geminiCalls.push('parseWhen');
      out = /kerak emas/.test(prompt) ? { date: null, time: null } : { date: localISO(3), time: '07:40' };
    } else if (prompt.includes('parsing step') && prompt.includes('executive')) {
      geminiCalls.push('parseRequest' + (hasMedia ? '+audio' : ''));
      lastParsePrompt = prompt;
      const nm = (prompt.match(/His new message: "{3}([\s\S]*?)"{3}/) || [])[1] || '';
      out = /Parijga/.test(nm) ? (parijReads++ || parijBlind ? { destination: 'Parij', destination_iata: 'PAR', ...(parijBlind ? {} : { date_from: localISO(9), one_way: true, travelers: 2 }) } : { destination: 'Parij', destination_iata: 'PAR', travelers: 2 })
        : /Idinga/.test(nm) ? { destination: 'Idin', destination_unknown: true, date_from: localISO(3) }
        : /Guanjovga/.test(nm) ? { destination: 'Guanchjou', destination_iata: 'CAN', date_from: localISO(3) }
        : /Xitoy/.test(nm)
        ? { destination: 'Xitoy', destination_kind: 'country', city_options: [{ name: 'Pekin', iata: 'BJS' }, { name: 'Shanxay', iata: 'SHA' }, { name: 'Guanchjou', iata: 'CAN' }], date_from: localISO(1), travelers: 1 }
        : /roʻyxatini ber/.test(nm) ? { wants_search: true }
        : /arzon/.test(nm)
        ? { destination: 'Guanchjou', origin: 'Toshkent', date_flex: 'noyabr oʻrtalari, borib-kelish eng arzon kunlarda', travelers: null }
        : /Dubai/.test(nm)
        ? { destination: 'Dubai', origin: 'Tashkent', travelers: /45/.test(nm) ? 45 : null }
        : { transcript: hasMedia ? "Istanbulga 12-noyabr ertalab uchishim kerak, 3 kunga." : null, origin: 'Tashkent', destination: 'Istanbul', origin_iata: 'TAS', destination_iata: 'IST', date_from: '2026-11-12', date_to: '2026-11-15', travelers: 1, flight_pref: 'morning, direct', baggage: /kg/.test(nm) ? '23 kg' : null, hotel: 'Levent, near the meeting', budget: null, notes: null };
    } else if (prompt.startsWith('You are a travel agent in Tashkent. Today')) {
      geminiCalls.push('mockAgentOffers');
      out = '1) HY 271 12.11 07:40-10:55 direct... 1450 USD free cancel\n2) TK 371 ... 1120 USD\n3) PC via Ankara ... 890 USD non-refundable';
    } else if (prompt.startsWith('You are a travel agent in Tashkent chatting')) {
      geminiCalls.push('mockAgentClarify');
      out = 'Option 2: 1 night penalty if cancelled within 72 hours.';
    } else if (prompt.includes('A travel agent is answering')) {
      offersRound++;
      geminiCalls.push('parseOffers#' + offersRound);
      const o = [
        { label: 'Option 1', airline: 'Uzbekistan Airways HY 271', outbound: '07:40 → 10:55', outbound_datetime: '2026-11-12T07:40', return: '15 Nov 19:30', stops: 'direct', hotel: 'Grand Levent 5*', distance: '5 min walk', total_price: 1450, currency: 'USD', refund: 'full', refund_note: 'free until 48 h before' },
        { label: 'Option 2', airline: 'Turkish Airlines TK 371', outbound: '09:15 → 12:30', outbound_datetime: '2026-11-12T09:15', return: '15 Nov 21:05', stops: 'direct', hotel: 'Sisli Park 4*', distance: '15 min taxi', total_price: 1120, currency: 'USD', refund: offersRound === 1 ? 'unknown' : 'penalty', refund_note: null },
        { label: 'Option 3', airline: 'Pegasus', outbound: '06:10 → 13:40', outbound_datetime: '2026-11-12T06:10', return: '15 Nov 18:00', stops: '1 stop via Ankara', hotel: 'Levent Residence 4*', distance: '10 min walk', total_price: 890, currency: 'USD', refund: 'none', refund_note: null },
      ];
      if (prompt.includes('SEARCHRESULT')) {
        o[0] = { ...o[0], flight_price: 412, hotel_price_night: 346, flight_link: 'https://www.uzairways.com/en/flights/HY271', hotel_link: 'https://www.grandlevent.example/book', date_out: '2026-12-12', date_back: '2026-12-15', baggage: '23 kg' };
        o[1] = { ...o[1], date_out: '2026-12-12', date_back: '2026-12-15', flight_link: 'https://www.turkishairlines.com/en/' };
        o[2] = { ...o[2], total_price: null, flight_price: 300, hotel_price_night: 50, date_out: '2026-12-12', date_back: '2026-12-15' };
      }
      out = { offers: o, recommended: 0, reason: 'Morning direct flight, hotel next to the meeting, and fully refundable.', origin_en: 'Tashkent', destination_en: 'Istanbul', area_en: 'Levent, Istanbul' };
      if (dupOffers) { o[1] = { ...o[0], label: 'Option 2' }; o[2] = { ...o[0], label: 'Option 3' }; out = { ...out, offers: o, recommended: 2, note: 'Bu kuni faqat bitta reys bor.' }; }
    } else if (prompt.startsWith('Reply with the single word')) {
      out = 'ok';
    } else if (prompt.startsWith('Transcribe')) {
      geminiCalls.push('transcribe'); out = { transcript: 'what is the status' };
    } else throw new Error('Unexpected Gemini prompt: ' + prompt.slice(0, 80));
    const text = typeof out === 'string' ? out : JSON.stringify(out);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
  }
  if (url.startsWith('https://api.travelpayouts.com/aviasales/v3/prices_for_dates')) {
    lastFaresQuery = new URL(url).searchParams; faresQueries.push(lastFaresQuery);
    const dep = lastFaresQuery.get('departure_at'); // like the real API: an exact date only matches that day
    if (faresDown) return new Response('{"success":false,"error":"Unauthorized"}', { status: 401 });
    if (anyDateFares) return new Response(JSON.stringify({ success: true, data: [{ origin: 'TAS', destination: lastFaresQuery.get('destination'), price: 300, airline: 'HY', flight_number: '271', departure_at: `${dep.length === 7 ? dep + '-15' : dep}T07:40:00+05:00`, return_at: null, transfers: 0, return_transfers: 0, duration_to: 320, link: '/search/TAS1IST1?t=HY1' }] }));
    return new Response(JSON.stringify({ success: true, data: [
      { origin: 'TAS', destination: 'IST', price: 412, airline: 'HY', flight_number: '271', departure_at: '2026-11-12T07:40:00+05:00', return_at: '2026-11-15T12:30:00+03:00', transfers: 0, return_transfers: 0, duration_to: 320, link: '/search/TAS1211IST15111?t=HY1' },
      { origin: 'TAS', destination: 'IST', price: 380, airline: 'C6', flight_number: '301', departure_at: '2026-11-25T05:05:00+05:00', return_at: '2026-11-28T10:00:00+03:00', transfers: 0, return_transfers: 0, duration_to: 335, link: '/search/TAS2511IST28111?t=C61' },
      { origin: 'TAS', destination: 'IST', price: 450, airline: 'TK', flight_number: '371', departure_at: '2026-11-14T09:15:00+05:00', return_at: '2026-11-17T21:05:00+03:00', transfers: 1, return_transfers: 0, duration_to: 400, link: '/search/TAS1411IST17111?t=TK1' },
      ...(cheapNear ? [{ origin: 'TAS', destination: 'IST', price: 300, airline: 'PC', flight_number: '101', departure_at: '2026-11-13T22:10:00+05:00', return_at: '2026-11-16T09:00:00+03:00', transfers: 0, return_transfers: 0, duration_to: 330, link: '/search/TAS1311IST16111?t=PC1' }] : []),
    ].filter((d) => dep.length === 7 || d.departure_at.startsWith(dep)).map((d) => (lastFaresQuery.get('one_way') === 'true' ? { ...d, return_at: null } : d)) }));
  }
  if (url.startsWith('https://api.telegram.org/file/')) {
    const id = decodeURIComponent(url.split('/f/')[1] || '');
    if (id === 'BROKEN') return new Response('gone', { status: 404 });
    return new Response(fakeFiles[id] || new Uint8Array([79, 103, 103, 83, 0, 1, 2, 3]));
  }
  if (url.startsWith('https://api.telegram.org/bot')) {
    const method = url.split('/').pop();
    let p;
    if (init.body instanceof FormData) { p = Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `<file ${v.size}B ${v.type}>`])); }
    else p = JSON.parse(init.body || '{}');
    sent.push({ method, p });
    const problem = checkTelegram(method, p);
    if (problem) { tgErrors.push(`${method}: ${problem}`); return new Response(JSON.stringify({ ok: false, description: 'Bad Request: ' + problem })); }
    let result = true;
    if (method === 'editMessageReplyMarkup') { // like Telegram: removing buttons that are already gone fails
      const key = `${p.chat_id}:${p.message_id}`;
      if (cleared.has(key)) return new Response(JSON.stringify({ ok: false, description: 'Bad Request: message is not modified' }));
      if (!p.reply_markup?.inline_keyboard?.length) cleared.add(key);
    }
    if (method === 'getWebhookInfo') result = { url: 'https://bot.example/telegram', allowed_updates: hookUpdates };
    if (method === 'setWebhook') hookUpdates = p.allowed_updates;
    if (method === 'sendMessage') result = { message_id: ++msgId, chat: { id: p.chat_id }, text: p.text };
    if (method === 'sendRichMessage' && richDown) return new Response(JSON.stringify({ ok: false, description: 'Bad Request: RICH_MESSAGE_INVALID' }));
    if (method === 'sendRichMessage' && process.env.DUMP_RICH) fs.appendFileSync(process.env.DUMP_RICH, p.rich_message.html + '\n\n'); // DUMP_RICH=<file>: every rich message, to read
    if (method === 'sendRichMessage') result = { message_id: ++msgId, chat: { id: p.chat_id }, rich_message: { blocks: [] } };
    if (method === 'sendPhoto') result = { message_id: ++msgId, chat: { id: p.chat_id }, photo: [{ file_id: 'PHOTO_' + msgId }] };
    if (method === 'sendDocument') result = { message_id: ++msgId, document: { file_id: 'FILE_' + msgId } };
    if (method === 'getFile') result = { file_path: 'f/' + encodeURIComponent(p.file_id) };
    if (tgGone && ['copyMessage', 'sendPhoto', 'sendDocument'].includes(method) && !(init.body instanceof FormData)) return new Response(JSON.stringify({ ok: false, description: 'Bad Request: message to copy not found' }));
    if (method === 'getMe') result = { username: 'test_trip_bot' };
    return new Response(JSON.stringify({ ok: true, result }));
  }
  throw new Error('Unexpected fetch ' + url);
};

// ---------- what real Telegram would reject ----------
const tgErrors = [];

// ---------- fake router (stands in for Gemini's routeMessage) ----------
const localISO = (days = 0) => new Date(NOW + 5 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);
const localHM = (min = 0) => new Date(NOW + 5 * 3600e3 + min * 60e3).toISOString().slice(11, 16);
const localMs = (days, hm) => Date.parse(`${localISO(days)}T${hm}:00Z`) - 5 * 3600e3;
let hookUpdates = ['message', 'callback_query']; // what the webhook was first set to receive
let OTHER_EVENT = 0;
function fakeRoute(prompt, hasMedia) {
  const msg = (prompt.match(/His message: "{3}([\s\S]*?)"{3}/) || [])[1] || '';
  const m = msg.toLowerCase();
  const pending = (prompt.match(/you asked him a question about it: "{3}([\s\S]*?)"{3}/) || [])[1];
  if (/yillik kalendar/.test(m)) return { intent: 'events_many' };
  // Cancel or move an event: the ids come from the calendar list in the prompt, as the real router reads them.
  const calIds = (word) => [...((prompt.match(/coming events[^\n]*\n"{3}([\s\S]*?)"{3}/) || [])[1] || '').matchAll(/^#(\d+) (.*)$/gm)].filter((x) => x[2].toLowerCase().includes(word)).map((x) => +x[1]);
  if (/majlisni oʻchir/.test(m)) return { intent: 'event_change', ec_action: 'delete', ec_ids: [] };
  if (/birovnikini oʻchir/.test(m)) return { intent: 'event_change', ec_action: 'delete', ec_ids: [OTHER_EVENT] };
  if (/kengashni oʻchir/.test(m)) return { intent: 'event_change', ec_action: 'delete', ec_ids: calIds('kengash') };
  if (/kengashni kechaga/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_date: localISO(-1) };
  if (/kengashni indinga/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_date: localISO(2) };
  if (/kengashni soat 17/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_time: '17:00' };
  if (/kengashni koʻchir/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), question: 'Qaysi vaqtga koʻchiray?' };
  if (pending && /kengashni koʻchir/.test(pending)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_date: localISO(12), ev_time: '09:30' };
  if (/safarni 3 kunlik/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('germaniya'), ev_date: localISO(40), ev_end_date: localISO(42) };
  if (/safarni 1 kun/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('germaniya'), ev_date: localISO(31) };
  if (/kengash ofisda/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_location: 'Bosh ofis' };
  if (/kengash zalda, 19/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_time: '19:00', ev_location: 'Majlislar zali' };
  if (/kengash 22 gacha/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_end_time: '22:00' };
  if (/germaniya 45-kungacha/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('germaniya'), ev_end_date: localISO(45) };
  if (/kengashni 24:00/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('kengash'), ev_time: '24:00', ev_date: '2027-02-30', ev_location: ' ' };
  if (/davom ofisda/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('davom'), ev_location: 'Ofis' };
  if (/davom 3 kungacha/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('davom'), ev_end_date: localISO(3) };
  if (/davom kechagacha/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds('davom'), ev_end_date: localISO(-1) };
  if (/hammasini oʻchir/.test(m)) return { intent: 'event_change', ec_action: 'delete', ec_ids: calIds('') };
  if (/hammasini 18 ga/.test(m)) return { intent: 'event_change', ec_action: 'move', ec_ids: calIds(''), ev_time: '18:00' };
  if (hasMedia && /^(audio|video)/.test(lastGeminiMime)) return { intent: 'trip', transcript: 'Istanbulga 12-noyabr ertalab uchishim kerak, 3 kunga.' };
  if (pending && /juma/.test(pending)) return { intent: 'event', ev_title: 'Uchrashuv', ev_date: localISO(4), ev_time: '10:00' };
  if (/uchib keldim/.test(m)) return { intent: 'trip_finish' };
  if (/agentga|arzonroq/.test(m)) return { intent: 'trip_note' };
  if (/chiptam/.test(m)) return { intent: 'trip_docs' };
  if (/xatoga/.test(m)) return { intent: 'chat', reply: 'x' };
  if (/cancel|отмен/.test(m)) return { intent: 'trip_cancel' };
  if (/status/.test(m)) return { intent: 'trip_status' };
  if (/juma kuni uchrashuv/.test(m)) return { intent: 'event', ev_title: 'Uchrashuv', ev_date: localISO(4), question: 'Uchrashuv soat nechada boʻladi?' };
  if (/hilton/.test(m)) return { intent: 'event', ev_title: 'Investorlar bilan uchrashuv', ev_date: localISO(1), ev_time: '15:00', ev_location: 'Hilton' };
  if (/15:30/.test(m)) return { intent: 'event', ev_title: 'Bank bilan qoʻngʻiroq', ev_date: localISO(1), ev_time: '15:30', ev_end_time: '16:00' };
  if (/har kuni/.test(m)) return { intent: 'reminder', rm_text: 'Dori ichish', rm_date: localISO(1), rm_time: '08:00', rm_repeat: 'daily' };
  if (/20 минут/.test(m)) return { intent: 'reminder', rm_text: 'Позвонить Бобуру', rm_date: localISO(0), rm_time: localHM(20), rm_repeat: 'none' };
  if (/kecha/.test(m)) return { intent: 'reminder', rm_text: 'Hisobot', rm_date: localISO(-1), rm_time: '09:00', rm_repeat: 'none' };
  if (/tarjima/.test(m)) return { intent: 'translate', tr_text: 'Hurmatli hamkorlar, uchrashuvni dushanbaga koʻchiramiz', tr_target: 'ru' };
  if (/xat yoz/.test(m)) return { intent: 'letter', lt_request: msg };
  if (/rejalarim/.test(m)) return { intent: 'agenda', ag_from: localISO(1), ag_to: localISO(1) };
  if (/rahmat/.test(m)) return { intent: 'chat', reply: 'Arzimaydi!' };
  if (/pitsa/.test(m)) return { intent: 'off_topic', reply: 'Klassik pitsa uchun xamir...' };
  if (/asdfgh/.test(m)) return { intent: 'off_topic' };
  if (/nihao/.test(m)) return { intent: 'chat', reply: 'Ni hao! Qaysi shaharga uchmoqchisiz?' };
  return { intent: 'trip' };
}

// ---------- driving helpers ----------
let updateId = 1;
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const settle = async () => { while (pending.length) await pending.shift(); };
async function update(u) {
  u.update_id = updateId++;
  const res = await worker.fetch(new Request('https://bot.example/telegram', { method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'sec' }, body: JSON.stringify(u) }), env, ctx);
  if ((await res.text()) !== 'ok') throw new Error('webhook rejected');
  await settle();
}
const owner = { id: 111, is_bot: false, first_name: 'Azizbek' };
const say = (text) => update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, text } });
const voice = () => update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, voice: { file_id: 'VOICE1', file_size: 9000, mime_type: 'audio/ogg' } } });
const tap = (data) => update({ callback_query: { id: 'cq' + updateId, from: owner, data, message: { message_id: msgId, chat: { id: 111 } } } });
const cron = async () => { await worker.scheduled({}, env, ctx); await settle(); };

let shown = 0;
function show(label) {
  console.log(`\n===== ${label}  [${new Date(NOW + 5 * 3600e3).toISOString().slice(5, 16).replace('T', ' ')} Tashkent]`);
  for (const s of sent.slice(shown)) {
    if (['answerCallbackQuery', 'editMessageReplyMarkup', 'sendChatAction', 'getFile', 'getWebhookInfo', 'setWebhook'].includes(s.method)) continue;
    const rm = s.p.reply_markup ? (typeof s.p.reply_markup === 'string' ? JSON.parse(s.p.reply_markup) : s.p.reply_markup) : null;
    const btns = rm ? [...(rm.inline_keyboard || []).flat().map((b) => `[${b.text} → ${b.callback_data || b.url}]`), ...(rm.keyboard || []).flat().map((b) => `⌨[${b.text}]`)].join(' ') : '';
    const body = s.p.text ?? s.p.caption ?? (s.p.document ? 'doc ' + s.p.document : '');
    console.log(`-> ${s.method} chat=${s.p.chat_id ?? ''}\n   ${String(body).replace(/\n/g, '\n   ')}${btns ? '\n   ' + btns : ''}`);
  }
  shown = sent.length;
}
const status = () => sqlite.prepare('SELECT id, status FROM trips ORDER BY id DESC LIMIT 1').get();
const lastText = () => sent.filter((x) => x.method === 'sendMessage').at(-1)?.p.text || '';
const assert = (c, m) => { if (!c) { console.error('ASSERTION FAILED: ' + m); process.exitCode = 1; } else console.log('   ok: ' + m); };

// ---------- scenario ----------
await update({ message: { message_id: 1, from: { id: 999, is_bot: false, first_name: 'Quvonchbek', username: 'quvonchbek_test' }, chat: { id: 999, type: 'private' }, text: 'hi' } });
show('stranger writes');
assert(sent.some((x) => x.p.chat_id === 999 && x.p.text.includes('999')), 'stranger gets their id, nothing else');
assert(sent.some((x) => x.p.chat_id === '111' && x.p.text.includes('@quvonchbek_test') && JSON.stringify(x.p.reply_markup).includes('ma:999')), 'the owner is told, with a "Give access" button');
const strangerNotes = () => sent.filter((x) => (x.p.text || '').startsWith('👤 New person')).length;
await update({ message: { message_id: 2, from: { id: 999, is_bot: false, first_name: 'Quvonchbek' }, chat: { id: 999, type: 'private' }, text: 'hello?' } });
assert(strangerNotes() === 1, 'the owner is told only once a day per person');

await say('salom'); show('first message, no language yet');
const lastKb = () => { const m = sent.filter((x) => x.method === 'sendMessage').at(-1); return JSON.stringify(m.p.reply_markup || ''); };
assert(lastKb().includes('lg:uz') && lastKb().includes('lg:ru'), 'first message asks for a language with flag buttons');
await say('/start'); show('/start');
assert(lastKb().includes('lg:uz') && lastKb().includes('🇷🇺'), '/start asks for a language');

await tap('lg:uz'); show('picked Uzbek');
assert(sqlite.prepare('SELECT lang FROM prefs WHERE telegram_id = 111').get()?.lang === 'uz', 'language saved');
assert(sent.some((x) => x.method === 'setMyCommands' && x.p.scope?.chat_id === 111 && x.p.commands[0].description === 'Asosiy menyu'), 'command menu set to Uzbek for this chat');
assert(lastKb().includes('"✈️ Safarlarim"') && lastKb().includes('"🗂 Kotib"'), 'bottom keyboard shows the two sections, with labels short enough for a narrow screen');
assert(lastText().includes('<b>Assalomu alaykum!</b>') && /<blockquote>• Istanbulga[\s\S]*<\/blockquote>$/.test(lastText()) && !/\/today|\/reminders|\/passport/.test(lastText()), 'welcome (as text, when the picture is off): a heading, the examples as one block, no list of commands');
await say('/passport AZIZBEK UBAYDULLAYEV, FA1234567, valid until 2031-05-01'); show('/passport');
const trav = sqlite.prepare('SELECT passport_enc FROM travelers').get();
assert(trav.passport_enc.startsWith('v1:') && !trav.passport_enc.includes('FA1234567'), 'passport stored encrypted');

await say('Need to go to Dubai'); show('vague request');
assert(status().status === 'collecting', 'vague request stays collecting');
assert(lastText().includes('Dubai') && lastText().includes('❓') && lastText().includes('yoʻlovchilar soni') && !/Aniqlashtirib.*bagaj/.test(lastText()), 'first request shows the card with ❓ and asks for everything missing at once (not baggage)');
await say('Dubai, 45 people'); show('impossible traveler count');
assert(lastParsePrompt.includes('Azizbek: Need to go to Dubai') && lastParsePrompt.includes('Bot: '), 'Gemini gets the recent conversation (both sides)');
assert(sqlite.prepare('SELECT fields FROM trips ORDER BY id DESC').get().fields.indexOf('"travelers"') === -1, 'an impossible traveler count is dropped and asked again');
await say('cancel'); show('cancel while collecting');

await voice(); show('voice note');
assert(status().status === 'draft' && lastText().includes('tarifga koʻra') && !lastText().includes('Eshitdim'), 'voice note: complete without baggage (left to the fare), not echoed back');
const audioCalls = () => geminiCalls.filter((c) => c === 'route+audio').length;
let before = audioCalls();
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, document: { file_id: 'M4A1', file_name: 'note.m4a', mime_type: 'audio/x-m4a', file_size: 50000 } } });
assert(audioCalls() === before + 1 && lastGeminiMime === 'audio/mp4', 'audio sent as a file is read (m4a -> audio/mp4)');
before = audioCalls();
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, video_note: { file_id: 'VN1', file_size: 300000, length: 240, duration: 8 } } });
assert(audioCalls() === before + 1 && lastGeminiMime === 'video/mp4', 'round video message is read');
assert(status().status === 'draft', 'still a draft after extra media');
const tripId = status().id;
{ // the look: the request is a card with one line per item; approve is green, cancel is red, edit has no colour
  const btn = (d) => sent.filter((x) => x.method === 'sendMessage').at(-1).p.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === d);
  assert(/<blockquote>📍 [^\n]+\n📅 [^\n]+\n👤 [^\n]+\n✈️ [^\n]+\n🧳 [^\n]+\n🏨 [^\n]+\n💰 [^\n]+(\n📝 [^\n]+)?<\/blockquote>/.test(lastText()), 'the request card is one block with an icon per line');
  assert(btn(`ap:${tripId}`).style === 'success' && btn(`cx:${tripId}`).style === 'danger' && !('style' in btn(`ed:${tripId}`)), 'approve is green, cancel is red, edit is plain');
}

await tap(`ap:${tripId}`); show('approve');
assert(status().status === 'sent', 'approved -> sent');
await tap(`ap:${tripId}`); show('tap approve again (stale button)');

advance(3); await cron(); show('cron: mock agent sends options with a gap');
assert(geminiCalls.includes('mockAgentOffers') && status().status === 'sent', 'gap found -> still sent, clarify asked');

advance(1); await cron(); show('cron: mock agent answers the gap');
assert(status().status === 'offers', 'options shown to owner');

await say('what is the status?'); show('status question');

await tap(`ch:${tripId}:0`); show('choose option 1');
assert(status().status === 'chosen', 'chosen');

advance(3); await cron(); show('cron: mock agent books, sends PDFs');
assert(status().status === 'booked', 'booked');
const rem = sqlite.prepare('SELECT type, due_at FROM reminders').all();
assert(rem.length === 2, 'two reminders scheduled');

NOW = rem[0].due_at + 1; await cron(); show('cron: check-in reminder (24 h before)');
NOW = rem[1].due_at + 1; await cron(); show('cron: leave-for-airport reminder (3 h before)');
NOW = Date.UTC(2026, 10, 16, 0, 0); await cron(); show('cron: trip over');
assert(status().status === 'done', 'trip closed as done');

// ---------- My trips section ----------
await say('✈️ Safarlarim');
assert(lastText().includes('<b>Mening safarlarim</b>'), 'the short keyboard label opens My trips');
await say('✈️ Mening safarlarim'); show('My trips (bottom keyboard)'); // the label used before: a keyboard sent earlier is still on his screen
assert(lastKb().includes('"nt"') && lastKb().includes('"mt"'), 'trips menu: new trip, all trips');
await tap('mt'); show('all trips');
assert(lastKb().includes(`tv:${tripId}`), 'trip list has a button per trip');
await tap(`tv:${tripId}`); show('trip card');
assert(lastText().includes('Bron') && lastKb().includes(`td:${tripId}`) && lastKb().includes(`tc:${tripId}`), 'trip card shows the booking, documents and calendar file');
let n0 = sent.length;
await tap(`td:${tripId}`); show('documents');
assert(sent.slice(n0).filter((x) => x.method === 'sendDocument').length === 2, 'both documents re-sent');
n0 = sent.length;
await tap(`tc:${tripId}`);
assert(sent.slice(n0).some((x) => x.method === 'sendDocument' && /text\/calendar/.test(x.p.document)), 'trip calendar file sent');
// a booking without a flight time: add it from the card
sqlite.prepare(`UPDATE trips SET status = 'booked', flight_at = NULL WHERE id = ?`).run(tripId);
sqlite.prepare('DELETE FROM reminders').run();
await tap(`tv:${tripId}`);
assert(lastKb().includes(`tf:${tripId}`), 'card offers to add the flight time');
await tap(`tf:${tripId}`); await say('19-noyabr 07:40'); show('flight time added');
assert(sqlite.prepare('SELECT flight_at FROM trips WHERE id = ?').get(tripId).flight_at === localMs(3, '07:40') && sqlite.prepare('SELECT COUNT(*) c FROM reminders').get().c === 2, 'flight time saved and reminders set');
sqlite.prepare(`UPDATE trips SET status = 'done' WHERE id = ?`).run(tripId);
sqlite.prepare('DELETE FROM reminders').run();

// second trip: agent never answers -> SLA reminder; then owner cancels
failNextGemini = true;
await say('/ru'); show('/ru');
assert(sqlite.prepare('SELECT lang FROM prefs WHERE telegram_id = 111').get()?.lang === 'ru', 'switched to Russian');
await say('Istanbul again please, same as before, 23 kg'); show('second trip');
assert(sent.filter((x) => x.method === 'sendMessage').at(-1).p.text.includes('Проверьте заявку'), 'draft card in Russian');
const t2 = status().id;
assert(geminiCalls.includes('503') && status().status === 'draft', 'Gemini 503 -> retried and succeeded');
await tap(`ap:${t2}`);
await say('/jobs');
sqlite.prepare('UPDATE jobs SET done_at = 1 WHERE done_at IS NULL').run(); // agent goes silent
advance(241); await cron(); show('cron: agent late');
assert(sqlite.prepare('SELECT sla_reminded FROM trips WHERE id = ?').get(t2).sla_reminded === 1, 'agent-late reminder sent');
const notes = () => sqlite.prepare(`SELECT COUNT(*) c FROM events WHERE action = 'to_agent:note' AND trip_id = ?`).get(t2).c;
await say('agentga ayt, deraza yonidagi joy kerak'); show('note for the agent (router)');
assert(notes() === 1 && lastText() === 'Передал агенту.', 'free message for the agent passed on');
await tap(`aw:${t2}`); await say('Ещё нужен трансфер из аэропорта'); show('note for the agent (button)');
assert(notes() === 2, '"write to agent" button passes the next message on');
await say('отмени поездку'); show('cancel request (Russian)');
assert(lastKb().includes('cy:'), 'Russian cancel word understood');
await tap(`cy:${t2}`); show('confirm cancel');
assert(status().status === 'cancelled', 'cancelled');

await say('/uz'); show('/uz');
assert(sent.filter((x) => x.method === 'sendMessage').at(-1).p.text.startsWith('Til: Oʻzbekcha'), 'switched back to Uzbek');
const pdf = new TextDecoder().decode(tinyPdf(["Yoʻlovchi: AZIZBEK", 'Toshkent → Istanbul']));
assert(pdf.includes("(Yo'lovchi: AZIZBEK)") && pdf.includes('(Toshkent -> Istanbul)') && !pdf.includes('?'), 'PDF keeps Uzbek letters');

await say('/log 12'); show('admin /log');

// a second admin who is not the owner
const admin2 = (text) => update({ message: { message_id: ++msgId, from: { id: 222, is_bot: false }, chat: { id: 222, type: 'private' }, text } });
let n = sent.length;
await say('/alltrips');
assert(sent.slice(n).some((x) => x.p.chat_id === 111 && /T-0003 · cancelled/.test(x.p.text)), 'the owner sees every trip with /alltrips');
n = sent.length;
await admin2('hello'); show('second admin plain message');
assert(sent.slice(n).some((x) => x.p.chat_id === 222 && JSON.stringify(x.p.reply_markup || '').includes('lg:uz')), 'an admin is a user too: first message asks for a language');
const tapAs = (who, data) => update({ callback_query: { id: 'cq' + updateId, from: { id: who, is_bot: false }, data, message: { message_id: msgId, chat: { id: who } } } });
await tapAs(222, 'lg:ru');
n = sent.length;
await admin2('/trips');
assert(sent.slice(n).some((x) => x.p.chat_id === 222 && x.p.text === 'Поездок пока нет. Напишите, куда и когда вам нужно поехать.'), "an admin's /trips shows their own trips (none), not the owner's");
await tapAs(222, `tv:${tripId}`);
assert(sent.at(-1).method === 'answerCallbackQuery' && sent.at(-1).p.text === O.ru.staleBtn, "an admin cannot open the owner's trip");
for (const c of ['/alltrips', '/log', '/now', `/fire T-000${tripId}`, `/setstatus T-000${tripId} done`]) {
  n = sent.length;
  await admin2(c);
  assert(sent.slice(n).filter((x) => x.p.chat_id === 222).every((x) => x.p.text === O.ru.unknownCmd), `an admin does not get the maintenance command ${c.split(' ')[0]}`);
}

// ---------- Personal secretary ----------
const mode = () => sqlite.prepare('SELECT mode FROM prefs WHERE telegram_id = 111').get()?.mode ?? null;
await say('🗂 Shaxsiy kotib'); show('secretary menu');
assert(['ag:t', '"rl"', 'sm:tr', 'sm:lt', '"cl"'].every((k) => lastKb().includes(k)), 'secretary menu: calendar, reminders, translate, letters, phone calendar');

await say('ertaga soat 15:00 da Hilton mehmonxonasida investorlar bilan uchrashuv'); show('add event');
const ev1 = sqlite.prepare('SELECT * FROM cal_events ORDER BY id DESC').get();
assert(ev1?.title === 'Investorlar bilan uchrashuv' && ev1.start_at === localMs(1, '15:00') && ev1.remind_at === ev1.start_at - 30 * 60e3 && lastKb().includes(`xd:${ev1.id}`), 'event added with a 30-minute heads-up');
await say('ertaga 15:30 da bank bilan qoʻngʻiroq'); show('overlapping event');
assert(lastText().includes('⚠️'), 'overlap with another event is flagged');
await say('juma kuni uchrashuv bor'); show('event without a time');
assert(lastText().includes('soat nechada') && mode() === 'clarify', 'asks for the missing time');
await say('soat 10 da'); show('answer with the time');
assert(sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c === 3 && mode() === null, 'the answer completes the event');

await say('har kuni ertalab 8 da dori ichishni eslatib tur'); show('daily reminder');
const rmDaily = sqlite.prepare(`SELECT * FROM user_reminders WHERE repeat = 'daily'`).get();
assert(rmDaily?.due_at === localMs(1, '08:00'), 'daily reminder set for tomorrow 08:00');
await say('напомни через 20 минут позвонить Бобуру'); show('reminder in 20 minutes');
const rm20 = sqlite.prepare(`SELECT * FROM user_reminders WHERE text = 'Позвонить Бобуру'`).get();
await say('kecha 9 da hisobotni eslat'); show('reminder in the past');
assert(lastText() === O.uz.reminderPast && mode() === 'clarify', 'a time in the past is questioned');
await say('/menu');
assert(mode() === null, 'a command clears a pending question');

await say('ertaga nima rejalarim bor?'); show('agenda (router)');
assert(lastText().includes('Investorlar bilan uchrashuv') && lastText().includes('Dori ichish') && lastText().includes('Ertaga'), "agenda lists tomorrow's events and reminders");
await tap('ag:w'); show('agenda: week');
assert(lastText().includes('Uchrashuv'), 'week view includes Friday');
await say('/today'); show('/today');
await say('/reminders'); show('/reminders');
assert(lastText().includes('Dori ichish') && lastText().includes('Позвонить Бобуру'), 'reminders list');

advance(21); { const mark = sent.length; await cron(); show('cron: 20-minute reminder');
var fired = sent.slice(mark).filter((x) => (x.p.text || '').includes('Позвонить Бобуру')); }
assert(fired.length === 1 && JSON.stringify(fired[0].p.reply_markup).includes(`rs:${rm20.id}:15`) && sqlite.prepare('SELECT done FROM user_reminders WHERE id = ?').get(rm20.id).done === 1, 'one-off reminder fires once, with snooze buttons');
await tap(`rs:${rm20.id}:15`); show('snooze 15 min');
advance(16); await cron(); show('cron: snoozed reminder');
assert(sent.filter((x) => x.p.text?.includes('Позвонить Бобуру')).length >= 3, 'snoozed reminder fires again');

NOW = localMs(1, '08:00'); await cron(); show('cron: next morning 08:00');
assert(sent.some((x) => x.p.text?.startsWith('☀️')) && sqlite.prepare('SELECT due_at FROM user_reminders WHERE id = ?').get(rmDaily.id).due_at === localMs(1, '08:00'), 'morning brief sent; daily reminder fired and moved to the next day');
await cron();
assert(sent.filter((x) => x.p.text?.startsWith('☀️')).length === 1, 'morning brief only once a day');
await tap(`rp:${rmDaily.id}`); show('stop the daily reminder');
assert(sqlite.prepare('SELECT done FROM user_reminders WHERE id = ?').get(rmDaily.id).done === 1, 'repeating reminder stopped');
NOW = ev1.remind_at + 1; await cron(); show('cron: 30 minutes before the meeting');
assert(lastText().includes('daqiqadan keyin') && lastText().includes('Investorlar'), 'heads-up before the event');
n0 = sent.length;
await tap(`xi:${ev1.id}`);
assert(sent.slice(n0).some((x) => x.method === 'sendDocument' && /text\/calendar/.test(x.p.document)), 'event .ics file');
await tap(`xd:${ev1.id}`); show('delete event');
assert(!sqlite.prepare('SELECT 1 FROM cal_events WHERE id = ?').get(ev1.id), 'event deleted');

await say('bu matnni rus tiliga tarjima qil: Hurmatli hamkorlar'); show('translate (router)');
assert(lastText().includes('UZ → RU') && lastText().includes('Уважаемые'), 'text translated');
await tap('sm:tr'); await tap('tm:en'); show('translate mode');
assert(mode() === 'translate', 'translate mode on');
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, photo: [{ file_id: 'PH1', file_size: 50000, width: 800, height: 600 }] } });
show('translate a photo');
assert(geminiCalls.at(-1) === 'translate+media' && lastGeminiMime === 'image/jpeg', 'photo sent to translation');
await say('Yana bir matn');
assert(geminiCalls.at(-1) === 'translate' && mode() === 'translate', 'stays in translate mode');
await say('✈️ Mening safarlarim');
assert(mode() === null, 'section button leaves translate mode');

// A photo of his year calendar with marked days: read, shown, added after he confirms (once).
const evBefore = sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c;
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, caption: 'yillik kalendarim', photo: [{ file_id: 'CALPHOTO', file_size: 90000, width: 1200, height: 900 }] } });
show('calendar photo');
assert(geminiCalls.at(-1) === 'readCalendar+media', 'calendar photo read');
assert(lastText().includes('Germaniya safari') && lastText().includes('Kengash') && lastText().includes('Belgilangan kun') && !lastText().includes('Oʻtgan') && lastText().includes('1 ta sana'), 'marked days listed, past one left out');
assert((lastText().match(/Kengash/g) || []).length === 1, 'a day read twice is listed once');
const ciBtn = lastKb().match(/ci:\d+/)?.[0];
assert(ciBtn && lastKb().includes('(3)'), 'add button with the count');
await tap(ciBtn); show('calendar added');
assert(sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c === evBefore + 3 && lastText().includes('3 ta reja'), 'three entries added');
const trip = sqlite.prepare(`SELECT * FROM cal_events WHERE title = 'Germaniya safari'`).get();
assert(trip.all_day === 1 && trip.end_at - trip.start_at === 10 * 86400e3, 'a marked trip is one all-day event over its days');
await tap(ciBtn);
assert(sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c === evBefore + 3, 'second tap adds nothing');
await tap('ag:y'); show('year with the trip');
assert((lastText().match(/Germaniya safari/g) || []).length === 1, 'the trip shows once in the year view');

// Cancelling or moving an event by message: the router names the event from his calendar list.
{
  const ev = (title) => sqlite.prepare('SELECT * FROM cal_events WHERE owner_id = 111 AND title = ?').get(title);
  const count = () => sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c;
  const k0 = ev('Kengash');
  assert(k0.start_at === localMs(10, '10:00') && k0.end_at === localMs(10, '12:00'), 'the imported meeting is there to change');
  await say('majlisni oʻchirib tashla'); show('delete: no such event');
  assert(lastText() === O.uz.eventNotFound && lastKb().includes('ag:w'), 'an event that is not there is said plainly, with the calendar buttons');
  // Another person's event can never be touched, whatever id comes back.
  OTHER_EVENT = sqlite.prepare(`INSERT INTO cal_events (owner_id, title, start_at, all_day, created_at) VALUES (222, 'Birovniki', ?, 0, ?)`).run(localMs(5, '10:00'), NOW).lastInsertRowid;
  await say('birovnikini oʻchir');
  assert(lastText() === O.uz.eventNotFound && sqlite.prepare('SELECT 1 FROM cal_events WHERE id = ?').get(OTHER_EVENT), "someone else's event is not found and not touched");
  await say('/chat'); // (any command: the next lines start clean)

  await say('kengashni soat 17 ga koʻchir'); show('move to another time');
  let k = ev('Kengash');
  assert(k.start_at === localMs(10, '17:00') && k.end_at === localMs(10, '19:00') && k.remind_at === k.start_at - 30 * 60e3 && k.reminded === 0, 'a new time keeps the day, the length and the heads-up');
  assert(lastText().includes('Koʻchirildi') && lastText().includes('17:00') && lastText().includes('Avval:') && lastText().includes('10:00') && lastKb().includes(`xd:${k.id}`), 'the message shows the new and the old time');
  await say('kengashni indinga koʻchir'); show('move to another day');
  k = ev('Kengash');
  assert(k.start_at === localMs(2, '17:00') && k.end_at === localMs(2, '19:00'), 'a new day keeps the time');
  await say('kengashni kechaga koʻchir'); show('move into the past');
  assert(lastText() === O.uz.movePast && mode() === 'clarify' && ev('Kengash').start_at === k.start_at, 'a past time is questioned and nothing changes');
  await say('/menu');
  await say('kengashni koʻchir'); show('move without a time');
  assert(lastText().includes('Qaysi vaqtga') && mode() === 'clarify' && ev('Kengash').start_at === k.start_at, 'asks where to move it');
  await say('12 kundan keyin 9:30 ga');
  k = ev('Kengash');
  assert(k.start_at === localMs(12, '09:30') && mode() === null, 'the answer moves it');
  const g0 = ev('Germaniya safari');
  await say('safarni 1 kun keyinga sur'); show('move a range');
  const g = ev('Germaniya safari');
  assert(g.all_day === 1 && g.start_at !== g0.start_at && g.end_at - g.start_at === g0.end_at - g0.start_at && g.remind_at == null, 'a range moves whole');

  await say('safarni 3 kunlik qil');
  const g3 = ev('Germaniya safari');
  assert(g3.start_at === localMs(40, '00:00') && g3.end_at === localMs(42, '00:00'), 'new first and last days are both used');

  // Several events fit: he picks one with a button.
  const before = count();
  await say('hammasini 18 ga koʻchir'); show('move: which one');
  const xm = lastKb().match(new RegExp(`xm:${k.id}:\\d+`))?.[0];
  assert(lastText() === O.uz.eventWhichMove && xm && lastKb().includes('"xn"') && !lastKb().includes(`xm:${OTHER_EVENT}:`), 'several matches: one button each, only his own');
  const listMsg = msgId; // the message with the buttons: a second tap comes from the same message
  await tap(xm); show('move: picked');
  assert(ev('Kengash').start_at === localMs(12, '18:00'), 'the picked event is moved');
  await update({ callback_query: { id: 'cq' + updateId, from: owner, data: xm, message: { message_id: listMsg, chat: { id: 111 } } } });
  assert(lastText().includes('Koʻchirildi') && sent.filter((x) => (x.p.text || '').includes('18:00') && (x.p.text || '').includes('Koʻchirildi')).length === 1, 'a second tap does nothing');
  await say('kengash ofisda boʻladi'); show('change the place only');
  k = ev('Kengash');
  assert(k.location === 'Bosh ofis' && k.start_at === localMs(12, '18:00') && lastText().includes('Oʻzgartirildi') && lastText().includes('Bosh ofis'), 'a new place alone changes only the place');
  await say('kengash zalda, 19 da'); show('new time and place');
  k = ev('Kengash');
  assert(k.location === 'Majlislar zali' && k.start_at === localMs(12, '19:00') && lastText().includes('Majlislar zali'), 'a new time and place change both');
  // A new end alone, a value that is not a real time, and an entry already under way.
  const r0 = ev('Kengash');
  await say('kengash 22 gacha davom etadi'); show('new end time only');
  k = ev('Kengash');
  assert(k.end_at === localMs(12, '22:00') && k.start_at === r0.start_at && k.remind_at === r0.remind_at && k.reminded === r0.reminded && lastText().includes('Oʻzgartirildi') && lastText().includes('22:00'), 'a new end time alone changes only the end');
  const gBefore = ev('Germaniya safari');
  await say('germaniya 45-kungacha');
  assert(ev('Germaniya safari').end_at === localMs(45, '00:00') && ev('Germaniya safari').start_at === gBefore.start_at, 'a new last day alone extends the range');
  await say('kengashni 24:00 ga'); show('a time that does not exist');
  assert(lastText() === O.uz.moveWhen && mode() === 'clarify' && ev('Kengash').start_at === k.start_at, 'values that are not a real date, time or place: asks, changes nothing, never silent');
  await say('/menu');
  sqlite.prepare(`INSERT INTO cal_events (owner_id, title, start_at, end_at, all_day, created_at) VALUES (111, 'Davom etayotgan safar', ?, ?, 1, ?)`).run(localMs(-1, '00:00'), localMs(1, '00:00'), NOW);
  await say('davom ofisda'); show('place of an entry under way');
  assert(ev('Davom etayotgan safar').location === 'Ofis' && lastText().includes('Oʻzgartirildi'), 'an entry already under way can get a new place');
  await say('davom 3 kungacha');
  assert(ev('Davom etayotgan safar').end_at === localMs(3, '00:00') && ev('Davom etayotgan safar').start_at === localMs(-1, '00:00'), 'and a new last day');
  await say('davom kechagacha');
  assert(lastText() === O.uz.movePast && ev('Davom etayotgan safar').end_at === localMs(3, '00:00'), 'an end in the past is questioned');
  await say('/menu');
  sqlite.prepare(`DELETE FROM cal_events WHERE title = 'Davom etayotgan safar'`).run();

  await say('hammasini oʻchir'); show('delete: which one');
  assert(lastText() === O.uz.eventWhichDelete && lastKb().includes(`xd:${k.id}`) && count() === before, 'deleting several asks which one and deletes nothing yet');
  await tap('xn');
  assert(count() === before, '"leave it" deletes nothing');

  await say('kengashni oʻchirib tashla'); show('delete: confirm');
  assert(lastText().includes(O.uz.eventDeleteAsk) && lastText().includes('Kengash') && lastKb().includes(`xd:${k.id}`) && lastKb().includes('"xn"') && count() === before, 'one match: asks before deleting');
  await tap(`xd:${k.id}`); show('delete: done');
  assert(!ev('Kengash') && count() === before - 1 && lastText().includes('<s>Kengash</s>'), 'deleted after the tap');
  await tap(`xd:${k.id}`);
  assert(count() === before - 1, 'a second tap deletes nothing else');
  sqlite.prepare('DELETE FROM cal_events WHERE id = ?').run(OTHER_EVENT);
}

// Files that could stall or flood the reader: a very long run of spaces, and a zip that unpacks far beyond what its header says.
{
  const enc = new TextEncoder();
  let t0 = performance.now(); // (the real clock: Date is the test's own)
  const spaced = await officeText(enc.encode('Reja' + ' '.repeat(400000) + '\n14-oktabr: kengash' + ' '.repeat(400000) + '\n'), 'text');
  assert(spaced.startsWith('Reja\n14-oktabr: kengash') && performance.now() - t0 < 1500, `a text file with long runs of spaces is read quickly (${Math.round(performance.now() - t0)} ms)`);
  const zipOf = (name, data, claimedSize) => { // one deflated entry; the header claims claimedSize bytes
    const n = enc.encode(name), d = new Uint8Array(deflateRawSync(data));
    const local = new Uint8Array(30 + n.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, d.length, true); lv.setUint32(22, claimedSize, true); lv.setUint16(26, n.length, true); local.set(n, 30);
    const cen = new Uint8Array(46 + n.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, d.length, true); cv.setUint32(24, claimedSize, true); cv.setUint16(28, n.length, true); cv.setUint32(42, 0, true); cen.set(n, 46);
    const end = new Uint8Array(22), ev2 = new DataView(end.buffer);
    ev2.setUint32(0, 0x06054b50, true); ev2.setUint16(8, 1, true); ev2.setUint16(10, 1, true); ev2.setUint32(12, cen.length, true); ev2.setUint32(16, local.length + d.length, true);
    const out = new Uint8Array(local.length + d.length + cen.length + end.length);
    out.set(local, 0); out.set(d, local.length); out.set(cen, local.length + d.length); out.set(end, local.length + d.length + cen.length);
    return out;
  };
  const ok = await officeText(zipOf('word/document.xml', enc.encode('<w:document><w:body><w:p><w:r><w:t>Salom</w:t></w:r></w:p></w:body></w:document>'), 80), 'docx');
  assert(ok === 'Salom', 'a small Word file made by hand is read');
  t0 = performance.now();
  const bomb = await officeText(zipOf('word/document.xml', new Uint8Array(40 * 1024 * 1024), 100), 'docx');
  assert(bomb === '', `a zip that unpacks to 40 MB behind a 100-byte header is stopped, not read (${Math.round(performance.now() - t0)} ms)`);
}

// Everything sent to the bot is kept: the message as it arrived, and the file's bytes (saved by the cron).
const inboxRow = (where) => sqlite.prepare(`SELECT * FROM inbox WHERE ${where} ORDER BY id DESC`).get();
const calRow = inboxRow(`file_id = 'CALPHOTO'`);
assert(calRow && calRow.kind === 'photo' && calRow.from_id === 111 && calRow.text === 'yillik kalendarim' && JSON.parse(calRow.raw).photo[0].file_id === 'CALPHOTO' && calRow.saved === 0, 'the photo is kept as it arrived');
assert(inboxRow(`kind = 'button' AND text LIKE 'ci:%'`), 'button taps are kept too');
await cron();
assert(inboxRow(`id = ${calRow.id}`).saved === 1 && sqlite.prepare('SELECT data FROM inbox_files WHERE inbox_id = ?').get(calRow.id).data.length === 8, 'the cron saves the file itself');
await say('/files'); show('/files');
assert(lastText().includes(`/file_${calRow.id}`) && lastText().includes('yillik kalendarim') && lastText().includes('saved'), '/files lists the photo');
await say(`/file_${calRow.id}`);
assert(sent.at(-1).method === 'copyMessage' && sent.at(-1).p.from_chat_id === 111 && sent.at(-1).p.message_id === calRow.message_id, '/file shows the original message');
tgGone = true; // the message was deleted and Telegram no longer has the file: the saved bytes are sent
await say(`/file_${calRow.id}`);
tgGone = false;
assert(sent.at(-1).method === 'sendDocument' && /<file 8B image\/jpeg>/.test(sent.at(-1).p.document), '/file falls back to the saved bytes');
const beforeInbox = sent.length;
await say('/inbox 80'); show('/inbox');
const inboxOut = sent.slice(beforeInbox).filter((x) => x.method === 'sendMessage').map((x) => x.p.text).join('\n');
assert(inboxOut.includes('yillik kalendarim') && inboxOut.includes('Azizbek (111)') && inboxOut.split('\n').length > 5, '/inbox lists every message');
await say('/chat'); assert(lastText().includes('/chat_111'), '/chat lists who has written');
const beforeChat = sent.length;
await say('/chat 111 200');
const chatOut = sent.slice(beforeChat).filter((x) => x.method === 'sendMessage').map((x) => x.p.text).join('\n');
assert(chatOut.includes('👤') && chatOut.includes('🤖') && chatOut.includes('yillik kalendarim') && !chatOut.includes('/file_'), '/chat shows both sides, without maintenance output');

// Edited messages and reactions are kept too. An edit is not acted on twice; he is told once to send it again.
{
  const hooks = sent.filter((x) => x.method === 'setWebhook');
  assert(hooks.length === 1 && hooks[0].p.url === 'https://bot.example/telegram' && hooks[0].p.secret_token === 'sec' && hooks[0].p.allowed_updates.includes('edited_message') && hooks[0].p.allowed_updates.includes('message_reaction') && !('drop_pending_updates' in hooks[0].p),
    'the cron asks Telegram once for edits and reactions too, same address and secret');
  const notes = () => sent.filter((x) => x.p.text === O.uz.editedNote).length;
  const evN = sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c, n0 = notes();
  await say('rahmat'); // the message he will edit
  const mid = sqlite.prepare(`SELECT message_id FROM inbox WHERE text = 'rahmat' ORDER BY id DESC`).get().message_id;
  const edit = (m, id = mid) => update({ edited_message: { message_id: id, from: owner, chat: { id: 111, type: 'private' }, edit_date: 1, ...m } });
  const logged = () => sqlite.prepare(`SELECT COUNT(*) c FROM chat_log WHERE text LIKE '[edited%'`).get().c;
  const l0 = logged();
  await edit({ text: 'rahmat' }); // Telegram also reports changes the bot cannot see (a link preview): the text is the same
  assert(notes() === n0 && logged() === l0 && sqlite.prepare(`SELECT COUNT(*) c FROM inbox WHERE kind = 'edit'`).get().c === 1, 'an "edit" with the same text is kept and not answered');
  await edit({ text: 'ertaga soat 15:00 da Hilton mehmonxonasida investorlar bilan uchrashuv' });
  assert(notes() === n0 + 1 && logged() === l0 + 1 && inboxRow(`kind = 'edit'`).text.includes('Hilton') && sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c === evN, 'an edited message is kept and answered with a note, not acted on again');
  await edit({ text: 'ertaga soat 16:00 da Hilton mehmonxonasida investorlar bilan uchrashuv' });
  assert(notes() === n0 + 1 && sqlite.prepare(`SELECT COUNT(*) c FROM inbox WHERE kind = 'edit'`).get().c === 3, 'a second edit is kept without a second note');
  await edit({ text: 'eski xabar, yangi matn' }, 7001);
  assert(notes() === n0 + 1 && inboxRow('message_id = 7001').kind === 'edit', 'an edit of a message the archive never saw is kept, with no note');
  await edit({ text: '/passport AZIZBEK TESTOV, FA1112223' }, 7002);
  assert(!sqlite.prepare(`SELECT 1 FROM inbox WHERE raw LIKE '%FA1112223%'`).get() && !sqlite.prepare(`SELECT 1 FROM chat_log WHERE text LIKE '%FA1112223%'`).get(), 'an edited /passport message is never stored in plain');
  await edit({ location: { latitude: 41.3, longitude: 69.2, live_period: 900 } }, 7003);
  assert(notes() === n0 + 1 && inboxRow(`message_id = 7003`).kind === 'edit', 'a moving live location is kept silently');
  await edit({ caption: 'yangi izoh', photo: [{ file_id: 'CALPHOTO', file_size: 90000, width: 1200, height: 900 }] }, 7004);
  assert(inboxRow(`message_id = 7004`).file_id == null, 'a new caption on a saved photo does not save the photo twice');
  await edit({ photo: [{ file_id: 'NEWPHOTO', file_size: 5000, width: 100, height: 100 }] }, 7005);
  assert(inboxRow(`message_id = 7005`).file_id === 'NEWPHOTO', 'a replaced photo is saved');
  // Passport data never reaches the archive in plain: not as a caption, not through the photo, not through a reply.
  await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, caption: '/passport AZIZBEK TESTOV, FA7778889, 2031-05-01', photo: [{ file_id: 'PASSPHOTO', file_size: 70000, width: 900, height: 600 }] } });
  const pp = inboxRow(`text = '/passport (hidden)'`);
  assert(pp && pp.file_id == null && !sqlite.prepare(`SELECT 1 FROM inbox WHERE raw LIKE '%FA7778889%' OR raw LIKE '%PASSPHOTO%' OR text LIKE '%FA7778889%'`).get() && !sqlite.prepare(`SELECT 1 FROM chat_log WHERE text LIKE '%FA7778889%'`).get(),
    'a /passport sent as a photo caption: neither the text nor the photo is kept');
  await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, text: 'rahmat', reply_to_message: { message_id: 1, date: 1, from: owner, text: '/passport AZIZBEK TESTOV, FA5556667' }, quote: { text: 'FA5556667', position: 0 } } });
  assert(!sqlite.prepare(`SELECT 1 FROM inbox WHERE raw LIKE '%FA5556667%'`).get() && JSON.parse(inboxRow(`text = 'rahmat'`).raw).reply_to_message.message_id === 1, 'a reply keeps only the id of the message it answers');
  const before = sent.length;
  await update({ message_reaction: { chat: { id: 111, type: 'private' }, message_id: 7001, user: owner, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '👎' }] } });
  assert(inboxRow(`kind = 'reaction'`).text === '👎' && inboxRow(`kind = 'reaction'`).from_id === 111 && sent.length === before, 'a reaction is kept, with no reply');
  await update({ edited_message: { message_id: 7006, from: { id: 999, is_bot: false, first_name: 'X' }, chat: { id: 999, type: 'private' }, edit_date: 1, text: 'salom' } });
  assert(sent.length === before && inboxRow(`from_id = 999 AND kind = 'edit'`), "a stranger's edit is kept and not answered");
}


// Any format: Word, Excel and PowerPoint are read; what cannot be read is said plainly, and still kept.
const sendDoc = (file_id, file_name, mime_type, caption, size = 20000) => update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, ...(caption ? { caption } : {}), document: { file_id, file_name, mime_type, file_size: size } } });
await sendDoc('DOCX1', 'plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'yillik kalendar');
assert(geminiCalls.at(-1) === 'readCalendar+media' && lastGeminiMime === 'text/plain' && lastGeminiText.includes('Germaniya, Berlin') && lastGeminiText.includes('{marked:FFFF00} 5–10 iyun'), 'a Word file is read (text and marked cells)');
await tap(lastKb().match(/cj:\d+/)[0]);
await sendDoc('XLSX1', 'plan.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'yillik kalendar');
assert(lastGeminiText.includes('A2: 2027-06-05 | B2: 2027-06-10 | C2: Yaponiya safari') && lastGeminiText.includes('A6: {marked:FF0000} 25'), 'an Excel file is read (dates and coloured cells)');
await tap(lastKb().match(/cj:\d+/)[0]);
await sendDoc('PPTX1', 'plan.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'yillik kalendar');
assert(lastGeminiText.includes('Yillik reja 2027') && lastGeminiText.includes('Avgust: Germaniya'), 'a PowerPoint file is read');
await tap(lastKb().match(/cj:\d+/)[0]);
const callsBeforeZip = geminiCalls.length;
await sendDoc('ZIP1', 'arxiv.zip', 'application/zip', 'mana'); show('unreadable file');
assert(lastText().includes('arxiv.zip') && lastText().includes('PDF') && geminiCalls.length === callsBeforeZip, 'a format that cannot be read is answered plainly');
assert(inboxRow(`file_id = 'ZIP1'`)?.kind === 'document', 'and it is kept anyway');
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, sticker: { file_id: 'STK1', file_size: 3000, is_animated: false, is_video: false, emoji: '👍' } } });
assert(lastText().includes('Word') && inboxRow(`file_id = 'STK1'`)?.kind === 'sticker', 'a sticker gets the "what I can read" answer and is kept');
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, location: { latitude: 41.3, longitude: 69.24 } } });
assert(JSON.parse(inboxRow(`kind = 'location'`).raw).location.latitude === 41.3, 'a location is kept');
await sendDoc('BIG1', 'katta.bin', 'application/octet-stream', null, 2500000);
await sendDoc('HUGE1', 'film.mkv', 'video/x-matroska', null, 30 * 1024 * 1024);
await sendDoc('BROKEN', 'buzilgan.bin', 'application/octet-stream', null, 500);
await update({ message: { message_id: ++msgId, from: { id: 987654, is_bot: false, first_name: 'Begona' }, chat: { id: 987654, type: 'private' }, document: { file_id: 'STRANGER1', file_name: 'x.pdf', mime_type: 'application/pdf', file_size: 900 } } });
for (let i = 0; i < 8; i++) await cron(); // a run saves a few files at a time
const big = inboxRow(`file_id = 'BIG1'`);
assert(big.saved === 1 && sqlite.prepare('SELECT COUNT(*) c, SUM(LENGTH(data)) n FROM inbox_files WHERE inbox_id = ?').get(big.id).c === 3 && sqlite.prepare('SELECT SUM(LENGTH(data)) n FROM inbox_files WHERE inbox_id = ?').get(big.id).n === 2500000, 'a large file is saved in pieces');
assert(inboxRow(`file_id = 'HUGE1'`).saved === 2, 'a file over 20 MB stays on Telegram (its id is kept)');
assert(inboxRow(`file_id = 'STRANGER1'`).saved === 5 && inboxRow(`file_id = 'STRANGER1'`).from_id === 987654, 'a stranger\'s message is kept, not their file');
assert(inboxRow(`file_id = 'ZIP1'`).saved === 1 && inboxRow(`file_id = 'STK1'`).saved === 1, 'unreadable files and stickers are saved as well');
tgGone = true; await say(`/file_${big.id}`); tgGone = false;
assert(/<file 2500000B /.test(sent.at(-1).p.document), 'pieces are put back together');
for (let i = 0; i < 6; i++) await cron();
assert(inboxRow(`file_id = 'BROKEN'`).saved === 3 && sent.some((x) => x.method === 'sendMessage' && /could not be saved after 5 tries/.test(x.p.text)), 'a file that cannot be downloaded: 5 tries, then the maintainer is told');
sqlite.exec('DROP TABLE inbox; DROP TABLE inbox_files');
await say('rahmat');
assert(inboxRow(`text = 'rahmat'`)?.kind === 'text', 'the archive tables are created by the bot when missing');

await tap('sm:lt'); await say('Germaniya elchixonasiga viza arizasini tezlashtirish haqida rasmiy xat'); show('letter');
const letter1 = sqlite.prepare('SELECT * FROM letters ORDER BY id DESC').get();
assert(letter1 && lastText().includes('Hurmatli janoblar') && lastKb().includes(`lr:${letter1.id}`), 'letter drafted');
await tap(`lr:${letter1.id}`); await say('qisqaroq qil'); show('revise letter');
const letter2 = sqlite.prepare('SELECT * FROM letters ORDER BY id DESC').get();
assert(letter2.id === letter1.id + 1 && geminiCalls.at(-1) === 'reviseLetter', 'letter revised');
await tap(`lt:${letter2.id}`); await tap(`lx:${letter2.id}:en`); show('letter to English');
assert(sqlite.prepare('SELECT lang FROM letters ORDER BY id DESC').get().lang === 'en', 'letter translated');
await say('Germaniya elchixonasiga viza boʻyicha xat yoz'); show('letter (router)');
assert(sqlite.prepare('SELECT COUNT(*) c FROM letters').get().c === 4, 'letter from a free message');

await say('rahmat'); show('small talk');
assert(lastText() === 'Arzimaydi!', 'small talk answered');
const callsBefore = geminiCalls.length;
await say('pitsa retseptini ayt'); show('off-topic question');
assert(lastText() === O.uz.offTopic && !lastText().includes('xamir') && geminiCalls.length === callsBefore + 1, 'an unrelated question gets the fixed answer, with no extra Gemini call');

await tap('cl'); show('phone calendar link');
const feedUrl = lastText().match(/https:\/\/bot\.example\/cal\/111\/[0-9a-f]{32}\.ics/)?.[0];
const feed = await worker.fetch(new Request(feedUrl), env, ctx);
const ics = await feed.text();
assert(feed.status === 200 && /text\/calendar/.test(feed.headers.get('content-type')) && ics.includes('Bank bilan') && ics.includes('BEGIN:VALARM') && ics.includes(`T-000${tripId}-flight`), 'calendar feed has events and trips');
assert((await worker.fetch(new Request('https://bot.example/cal/' + '0'.repeat(32) + '.ics'), env, ctx)).status === 404, 'wrong calendar link is refused');
assert((await worker.fetch(new Request(feedUrl.replace('/cal/111/', '/cal/222/')), env, ctx)).status === 404, "one user's calendar token does not open another's");
await tap('cr');
const newFeed = lastText().match(/https:\/\/bot\.example\/cal\/111\/[0-9a-f]{32}\.ics/)?.[0];
assert(newFeed && newFeed !== feedUrl && (await worker.fetch(new Request(feedUrl), env, ctx)).status === 404 && (await worker.fetch(new Request(newFeed), env, ctx)).status === 200, 'a new calendar link: the old one stops working, the new one works');

// repeat rules
const tzE = { TZ_OFFSET_MIN: '300' };
assert(nextDue(tzE, Date.parse('2027-01-31T04:00:00Z'), 'monthly') === Date.parse('2027-02-28T04:00:00Z'), 'monthly repeat keeps to the month end');
assert(nextDue(tzE, Date.parse('2026-11-06T04:00:00Z'), 'weekdays') === Date.parse('2026-11-09T04:00:00Z'), 'weekday repeat skips the weekend');
{ // the whole year in one message: repeating reminders once, days grouped by month
  sqlite.prepare('INSERT INTO user_reminders (owner_id, text, due_at, repeat, created_at) VALUES (?, ?, ?, ?, ?)').run(111, 'Vitamin', Date.now() + 3600e3, 'daily', Date.now());
  const n1 = sent.length;
  await tap('ag:y'); show('agenda: year');
  const year = sent.slice(n1).filter((x) => x.method === 'sendMessage');
  assert(year.length === 1 && year[0].p.text.includes(O.uz.repeatsTitle) && (year[0].p.text.match(/Vitamin/g) || []).length === 1 && /🗓 (Noyabr|Dekabr) 2026/.test(year[0].p.text), 'year view: one message, a daily reminder listed once, days grouped by month');
}

assert(sqlite.prepare(`SELECT COUNT(*) c FROM chat_log WHERE dir = 'out'`).get().c > 50 && sqlite.prepare(`SELECT COUNT(*) c FROM chat_log WHERE text LIKE '%FA1234567%'`).get().c === 0, 'both sides of the chat are logged, the passport never');
// flexible dates: no invented date, nothing blocks, the agent is asked for the cheapest dates
await say('Guanchjouga oyning oʻrtalarida, qaysi kuni arzon boʻlsa, borib kelish'); show('flexible dates');
const flexTrip = status().id;
assert(status().status === 'draft' && lastKb().includes(`ap:${flexTrip}`), 'flexible dates: approve button right away');
assert(/Sanalar: [^\n❓]*moslashuvchan/.test(lastText()) && !lastText().includes('15-noyabr') && lastText().includes('Bilmasangiz'), 'card shows the flexible window, no invented date, optional questions only');
await tap(`ap:${flexTrip}`);
assert(!/undefined/.test(sqlite.prepare(`SELECT detail FROM events WHERE action = 'to_agent:request' AND trip_id = ?`).get(flexTrip)?.detail || ''), 'agent request: unknown traveler count shows as not set, not "undefined"');
assert(/eng arzon sanalarni/.test(sqlite.prepare(`SELECT detail FROM events WHERE action = 'to_agent:request' AND trip_id = ?`).get(flexTrip)?.detail || ''), 'agent is asked for the cheapest dates');
await say('/cancel'); await tap(`cy:${flexTrip}`);

// ---------- search mode: no agent, the bot finds flights and hotels itself ----------
env.AGENT_MODE = 'search';
await say('Istanbul again please, same as before, 23 kg'); show('search mode: request');
assert(!/agent/i.test(lastText()), 'search mode: the request card never mentions an agent');
await tap(`cx:${status().id}`);
await say('Guanchjouga oyning oʻrtalarida, qaysi kuni arzon boʻlsa, borib kelish');
assert(!/agent/i.test(lastText()) && lastText().includes('har bir variantda koʻrsatiladi') && lastText().includes('shunday yuboravering.'), 'search mode: baggage and optional lines without the agent');
await tap(`cx:${status().id}`);
await say('/help');
assert(lastText().includes('Reys va mehmonxona qidirish') && !/turagent/i.test(lastText()), 'search mode: help describes search, not an agent');
await say('/passport');
assert(!/agent/i.test(lastText()), 'search mode: passport instructions do not mention an agent');
await say('Istanbul again please, same as before, 23 kg');
const sTrip = status().id;
env.TRAVELPAYOUTS_MARKER = '12345'; // no token here: the fallback path (Gemini with Google Search writes the options)
await tap(`ap:${sTrip}`); show('search mode: approve');
assert(sent.filter((x) => x.method === 'sendMessage').at(-2).p.reply_markup.inline_keyboard[0][0].text === 'Tasdiqlash va qidirish', 'search mode: the card says approve and search');
assert(lastText().startsWith('🔎') && sqlite.prepare(`SELECT COUNT(*) c FROM jobs WHERE kind = 'search_offers' AND trip_id = ? AND done_at IS NULL`).get(sTrip).c === 1, 'approve queues a search, not a message to an agent');
await cron(); show('cron: search');
assert(geminiCalls.includes('search+google') && status().status === 'offers', 'search runs with Google Search and shows options (no clarification round)');
assert(lastText().includes('aviasales.uz/search/TAS1212IST15121?marker=12345') && lastText().includes('booking.com/searchresults.html?ss=Levent%2C+Istanbul') && !/ss=(Grand|Sisli|Levent\+Residence)/.test(lastText()) && !lastText().includes('uzairways.com') && !lastText().includes('grandlevent.example') && !lastText().includes('google.com'), 'options link to Aviasales (with the affiliate marker) and a Booking.com search of his area, never a hotel by name or page URLs Gemini wrote');
assert(lastText().includes('Narxlar taxminiy'), 'without Aviasales data the card says the prices are approximate');
assert(!lastText().includes('turkishairlines.com'), 'a bare home page (airline site with nothing filled in) is not shown');
assert(lastText().includes('450 USD</b> (✈️ 300 + 🏨 50/kecha)') && !/narxi nomaʼlum \(/.test(lastText()), 'only flight and hotel prices given: the total is computed (no "price unknown" next to prices)');
assert(lastText().includes('1 450 USD</b> (✈️ 412 + 🏨 346/kecha)'), 'the total is split into the flight (as on Aviasales) and the hotel per night');
delete env.TRAVELPAYOUTS_MARKER;
assert(!sent.slice(-6).some((x) => (x.p.text || '').includes('Bot → agent')), 'nothing is mirrored to an agent');
assert(lastText().includes('ss=Levent%2C+Istanbul&amp;checkin=2026-12-12&amp;checkout=2026-12-15') && lastText().includes('nflt=oos%3D1'), 'hotel search: his area, the stay dates, only hotels with rooms for those dates');
await tap(`ch:${sTrip}:0`); show('search mode: choose');
assert(status().status === 'chosen' && lastKb().includes('"url":"https://www.aviasales.uz/search/TAS1212IST15121') && lastKb().includes(`bk:${sTrip}`), 'choosing shows booking links (Aviasales first) and "I booked it"');
n0 = sent.length;
await tap(`bk:${sTrip}`); show('search mode: booked');
assert(status().status === 'booked' && sent.slice(n0).some((x) => x.method === 'sendDocument' && /text\/calendar/.test(x.p.document)), '"I booked it" completes the trip with the calendar file');
assert(sent.slice(n0).some((x) => (x.p.text || '').includes('qidiruvdan olindi') && JSON.stringify(x.p.reply_markup).includes(`tf:${sTrip}`)), 'after "I booked it": the time came from the search, send the ticket or change it');
assert(JSON.parse(sqlite.prepare('SELECT fields FROM trips WHERE id = ?').get(sTrip).fields).date_from === '2026-11-12', 'dates kept');
await tap(`tv:${sTrip}`);
assert(lastKb().includes(`bl:${sTrip}`) && !lastKb().includes('aw:'), 'card: booking links, no "write to agent"');

// with the Aviasales data: options are built from real fares only (no Gemini for flights); hotels separately
{
  env.TRAVELPAYOUTS_TOKEN = 'tp-test'; env.TRAVELPAYOUTS_MARKER = '12345';
  const realTrip = async (from, to) => {
    await say('Istanbul again please, same as before, 23 kg'); const id = status().id;
    const f = JSON.parse(sqlite.prepare('SELECT fields FROM trips WHERE id = ?').get(id).fields);
    Object.assign(f, { date_from: from, date_to: to, destination_iata: 'IST' });
    sqlite.prepare('UPDATE trips SET fields = ? WHERE id = ?').run(JSON.stringify(f), id);
    const g0 = geminiCalls.length;
    await tap(`ap:${id}`); await cron();
    return { id, gem: geminiCalls.slice(g0) };
  };
  let r = await realTrip('2026-11-12', '2026-11-15'); show('real fares: exact date');
  const ro = JSON.parse(sqlite.prepare('SELECT offers FROM trips WHERE id = ?').get(r.id).offers);
  assert(status().status === 'offers' && r.gem.length === 0, 'real fares: flights and hotel links built in code (no Gemini call, nothing invented)');
  assert(ro.length === 2 && ro[0].airline === 'Uzbekistan Airways · HY 271' && lastText().includes('12-noyabr, 07:40') && lastText().includes('toʻgʻri reys') && lastText().includes('412 USD'), 'the option shows the real flight, its date and time, stops and price');
  { // the look: each option is its own card, the hotels are a card, the recommended option's button is blue
    const m = sent.filter((x) => x.method === 'sendMessage').at(-1).p, rec = JSON.parse(sqlite.prepare('SELECT recommended r FROM trips WHERE id = ?').get(r.id).r);
    const btns = m.reply_markup.inline_keyboard.flat().filter((b) => (b.callback_data || '').startsWith('ch:'));
    assert((m.text.match(/<blockquote><b>(⭐ )?\d-variant · [^<]+<\/b>/g) || []).length === ro.length && /<blockquote>🏨 <b>Mehmonxonalar<\/b>[\s\S]*5★<\/a>[\s\S]*<\/blockquote>/.test(m.text) && /🛫 Ketish: [^\n]+\n🛬 Qaytish: /.test(m.text),
      'each option is a card (title and price in bold, departure and return lines); the hotels are a card');
    assert(btns.length === ro.length && btns.every((b, i) => (i === rec ? b.style === 'primary' : !('style' in b))) && m.text.includes(`<b>⭐ ${ro[rec].label}`), 'the recommended option has a star and a blue button; the others are plain');
  }
  assert(ro[1].airline === 'Turkish Airlines · TK 371' && lastText().includes('14-noyabr (+2), 09:15') && lastText().includes('17-noyabr (+2)') && lastText().includes('yaqin kunlardagi reyslar ham qoʻshildi'), 'one flight on his day: nearby days added, each date marked');
  assert(lastText().includes('aviasales.uz/search/TAS1211IST15111?marker=12345') && !lastText().includes('Bagaj:') && !lastText().includes('Bekor qilish:'), 'Aviasales link for exactly those dates; no guessed baggage or refund terms');
  assert(lastText().includes('ss=Istanbul&amp;checkin=2026-11-12&amp;checkout=2026-11-15') && lastText().includes('nflt=oos%3D1%3Bclass%3D5&amp;order=bayesian_review_score">5★</a>') && lastText().includes('class%3D4') && lastText().includes('Booking.com’da shu kunlar uchun'), 'hotels: Booking.com searches for his area and stay dates, by star level (no hotel names from Gemini)');
  { // the options as a picture: the flights are drawn, the links, hotels and buttons sit under it; text if drawing fails
    const photos = () => sent.filter((x) => x.method === 'sendPhoto'), p0 = photos().length;
    env.PICTURES = 'on'; env.toPng = nodePng;
    let n1 = sent.length;
    await tap(`ov:${r.id}`); show('real fares: the options as a picture');
    let m = sent.slice(n1).find((x) => x.method === 'sendPhoto')?.p, rm = m && JSON.parse(m.reply_markup);
    const size = +(/<file (\d+)B image\/png>/.exec(m?.photo || '') || [])[1];
    assert(m && size > 20000 && !sent.slice(n1).some((x) => x.method === 'sendMessage'), 'the options are sent as one picture (a real PNG), not as text');
    assert(m.caption.includes('aviasales.uz/search/TAS1211IST15111?marker=12345') && m.caption.includes('class%3D5') && m.caption.includes('<b>1-variant</b>') && m.caption.includes('⭐') && m.caption.includes('Aviasales’dan') && m.caption.includes('yaqin kunlardagi reyslar ham qoʻshildi'),
      'under the picture: each option with its Aviasales link, the hotel links, the note about nearby days, where the prices come from');
    assert(rm.inline_keyboard.flat().filter((b) => (b.callback_data || '').startsWith('ch:')).length === ro.length && rm.inline_keyboard.flat().some((b) => b.style === 'primary'), 'the same choice buttons are under the picture');
    assert(sqlite.prepare(`SELECT text FROM chat_log WHERE dir = 'out' ORDER BY id DESC`).get().text.startsWith('[picture: options]'), 'the picture and its text are in the chat log');
    env.toPng = async () => { throw new Error('no drawing today'); };
    n1 = sent.length;
    await tap(`ov:${r.id}`); show('real fares: picture fails, text instead');
    assert(!sent.slice(n1).some((x) => x.method === 'sendPhoto') && lastText().includes('12-noyabr, 07:40') && sqlite.prepare(`SELECT COUNT(*) c FROM events WHERE action = 'picture_failed'`).get().c === 1, 'drawing failed: the same options arrive as text, and the failure is logged');
    env.toPng = nodePng;
    sqlite.prepare(`UPDATE trips SET fields = json_set(fields, '$.destination', '广州') WHERE id = ?`).run(r.id);
    n1 = sent.length;
    await tap(`ov:${r.id}`);
    assert(!sent.slice(n1).some((x) => x.method === 'sendPhoto') && lastText().includes('广州'), 'a city in letters the font lacks: text, so nothing is shown cut');
    sqlite.prepare(`UPDATE trips SET fields = json_set(fields, '$.destination', 'Istanbul') WHERE id = ?`).run(r.id);
    assert(clean('Dubay ✈️ 🎉') === 'Dubay' && drawable('Toshkent → Istanbul') && drawable('Ташкент → Стамбул') && !drawable('广州'), 'pictures keep only letters the font has');
    // welcome and the calendar
    n1 = sent.length;
    await say('/help'); show('welcome with the banner');
    m = sent.slice(n1).find((x) => x.method === 'sendPhoto')?.p;
    assert(m && /image\/png/.test(m.photo) && m.caption.includes('<blockquote>• Istanbulga') && !/\/today|\/passport/.test(m.caption) && JSON.parse(m.reply_markup).keyboard[0].length === 2, 'welcome: a banner with the examples under it, no list of commands, the two bottom buttons');
    n1 = sent.length;
    await tap('ag:y'); show('year as a picture');
    const cal = sent.slice(n1).filter((x) => x.method === 'sendPhoto' || x.method === 'sendMessage');
    assert(cal[0]?.method === 'sendPhoto' && /image\/png/.test(cal[0].p.photo) && (cal.length === 1 ? cal[0].p.caption.includes('📅') && !!cal[0].p.reply_markup : cal[1].method === 'sendMessage' && !!cal[1].p.reply_markup),
      'year view: the months as a picture; the list under it, or right after it when it is long');
    const pic = () => sent.slice(n1).find((x) => x.method === 'sendPhoto')?.p, lastLog = () => sqlite.prepare(`SELECT text FROM chat_log WHERE dir = 'out' ORDER BY id DESC`).get().text;
    n1 = sent.length;
    await tap('ag:w'); show('a week as a card');
    assert(pic() && !pic().caption && JSON.parse(pic().reply_markup).inline_keyboard[0].length === 4 && lastLog().startsWith('[picture: plan]') && lastLog().includes('Uchrashuv'), 'a week: the plan is a card with the same buttons; the list itself is kept in the chat log');
    n1 = sent.length;
    await say('🗂 Kotib'); show('secretary section as a card');
    assert(pic() && pic().caption.includes('<blockquote>') && pic().reply_markup.includes('"ag:t"') && pic().reply_markup.includes('📲 Telefonga ulash') && !sent.slice(n1).some((x) => x.method === 'sendMessage'), 'secretary section: today and tomorrow as a card, the examples under it, short button labels');
    n1 = sent.length;
    await say('✈️ Safarlarim'); show('trips section as a card');
    assert(pic() && pic().caption === O.uz.tripsHint && pic().reply_markup.includes(`"tv:${r.id}"`) && pic().reply_markup.includes('📋 Barchasi') && lastLog().includes('Variantlar tayyor'), 'trips section: the current trip with its steps as a card');
    n1 = sent.length;
    await tap(`tv:${r.id}`); show('trip card as a picture');
    assert(pic() && pic().caption.includes('→ Istanbul') && pic().caption.includes('T-00') && pic().reply_markup.includes(`"ov:${r.id}"`), 'one trip: a card with its buttons');
    env.toPng = async () => { throw new Error('no drawing today'); };
    n1 = sent.length;
    await say('🗂 Kotib');
    assert(!pic() && lastText().includes('Shaxsiy kotib') && lastText().includes('<blockquote>'), 'drawing failed: the section opens as text');
    env.PICTURES = 'off'; delete env.toPng;
  }
  { // rich messages: tables and buttons inside the message; plain text whenever they cannot be used
    const richOf = () => sent.slice(n1).find((x) => x.method === 'sendRichMessage')?.p.rich_message.html, texts = () => sent.slice(n1).filter((x) => x.method === 'sendMessage');
    let n1 = sent.length;
    env.RICH = 'on';
    await tap(`ov:${r.id}`); show('real fares: the options as a rich message');
    let html = richOf();
    assert(html && !texts().length && (html.match(/<h4>(?!🏨)/g) || []).length === ro.length && (html.match(/<tg-button type="callback_data"[^>]*data="ch:/g) || []).length === ro.length && /style="primary" data="ch:[^"]+">★ Tanlash/.test(html),
      'options: one block per option, each with its own choose button inside the message; the recommended one is blue');
    assert(!html.includes('<table') && (html.match(/<p>✈️ [^<]+<br>🛫 [^<]+<br>🛬 [^<]+/g) || []).length === ro.length && /🛫 12-noyabr, \d\d:\d\d( → \d\d:\d\d)?( · \d+ soat( \d+ daq)?)?</.test(html) && !/yoʻlda/.test(html),
      'options: each one is three tight lines (flight, out with landing time and time in the air, back), not a table');
    assert(html.includes('<tg-button type="url" url="https://www.aviasales.uz/search/TAS1211IST15111?marker=12345">Aviasales</tg-button>') && /<h4>🏨 Mehmonxonalar · 12–15-noyabr<\/h4><p>Booking\.com[^<]*<\/p><tg-button-row>[\s\S]*class%3D5/.test(html) && html.includes(`data="ot:${r.id}"`) && html.includes('<footer>') && html.trimEnd().endsWith('</tg-button-row>'),
      'options: Aviasales and Booking.com as buttons of that option, the hotels under their own small heading with the dates in short, the price note above the last button');
    assert(sqlite.prepare(`SELECT text FROM chat_log WHERE dir = 'out' ORDER BY id DESC`).get().text.includes('12-noyabr, 07:40'), 'the chat log keeps the options as plain text');
    n1 = sent.length;
    await say('🗂 Kotib'); show('secretary section as a rich message');
    html = richOf();
    assert(html && html.includes('<h3>') && html.includes('data="ag:t"') && html.includes('data="cl"') && html.includes('<blockquote>'), 'secretary section: a heading, the plan, the buttons inside the message, the examples');
    n1 = sent.length;
    await say('✈️ Safarlarim'); show('trips section as a rich message');
    html = richOf();
    assert(html && /<input type="checkbox" checked>Soʻrov tasdiqlandi/.test(html) && /<input type="checkbox" checked>Variantlar topildi/.test(html) && /<input type="checkbox">Variant tanlandi/.test(html) && /<input type="checkbox">Bron qilindi/.test(html)
      && html.includes(`data="tv:${r.id}"`) && /<mark>variantlar tayyor<\/mark> · 12–15-noyabr · /.test(html), 'trips section: what has been reached is ticked, what has not is not; the status marked, the dates in short');
    n1 = sent.length;
    await say('/reminders');
    assert(richOf()?.includes('<tg-button type="callback_data"') && !texts().length, 'any message with buttons carries them inside the message');
    n1 = sent.length;
    await say('/now');
    assert(!richOf() && texts().length === 1, 'a message without buttons stays an ordinary message');
    // a tap on a button that must not be used twice: the message is sent again without its callback buttons
    n1 = sent.length;
    await update({ callback_query: { id: 'cqr', from: owner, data: 'lg:uz', message: { message_id: 4242, chat: { id: 111 }, rich_message: { blocks: [{ type: 'paragraph', text: 'Tilni tanlang' }, { type: 'buttons', buttons: [{ text: 'Oʻzbekcha', callback_data: 'lg:uz' }] }, { type: 'buttons', buttons: [{ text: 'Sayt', url: 'https://example.com' }] }] } } } });
    const ed = sent.slice(n1).find((x) => x.method === 'editMessageText')?.p;
    assert(ed?.message_id === 4242 && ed.rich_message.blocks.length === 2 && ed.rich_message.blocks[1].buttons[0].url, 'used buttons are removed from a rich message (link buttons stay)');
    // Telegram refuses a rich message: the same content goes as text with ordinary buttons
    richDown = true; n1 = sent.length;
    await tap(`ov:${r.id}`); show('rich refused: text instead');
    assert(texts().length === 1 && texts()[0].p.text.includes('12-noyabr, 07:40') && texts()[0].p.reply_markup.inline_keyboard.length > 1 && sqlite.prepare(`SELECT COUNT(*) c FROM events WHERE action = 'rich_failed'`).get().c >= 1, 'rich message refused: the options arrive as text with buttons, and the refusal is logged');
    richDown = false;
    // /plain: someone on an old app
    n1 = sent.length;
    await say('/plain'); await tap(`ov:${r.id}`);
    assert(!richOf() && texts().some((x) => x.p.text.includes('oddiy koʻrinishda')) && texts().at(-1).p.reply_markup?.inline_keyboard, '/plain: this person gets ordinary messages from then on');
    n1 = sent.length;
    await say('/rich'); await tap(`ov:${r.id}`);
    assert(richOf(), '/rich: back to rich messages');
    // the trip card: a table whose values fit one line (short dates, no "yoʻlda"), labels that cannot break
    n1 = sent.length;
    await tap(`tv:${r.id}`); show('trip card as a rich message');
    html = richOf();
    assert(html && html.includes('<td>Sanalar</td><td align="right"><b>12–15-noyabr (3 kecha)</b></td>') && html.trimEnd().endsWith('</tg-button-row>'), 'trip card: the dates in short, the buttons last');
    // the request card: only what he gave gets a row, a missing item is a marked "?" (never a cell with only an emoji)
    const { draftRich } = await import('../src/flow.js'), { kb } = await import('../src/telegram.js'), { checkRich } = await import('./telegram-rules.mjs'), OO = O;
    const card = draftRich(OO.uz, 'uz', { code: 'T-0099', fields: { origin: 'Toshkent', destination: 'Dubay', date_from: '2026-12-18', date_to: '2026-12-21' } }, 'Yoʻlovchilar soni?', kb([[['Tasdiqlash', 'ap:1']]]));
    assert(checkRich(card) === null && card.includes('<td>📍&nbsp;Yoʻnalish</td>') && card.includes('<b>18–21-dekabr (3 kecha)</b>') && card.includes('<td>👤&nbsp;Yoʻlovchilar</td><td align="right"><b><mark>?</mark></b></td>')
      && (card.match(/<tr>/g) || []).length === 3 && card.includes('<footer>Parvoz, mehmonxona, byudjet: belgilanmagan') && card.trimEnd().endsWith('</tg-button-row>'),
      'request card: three rows, the missing one a marked "?", unset wishes in one small line, buttons last');
    const full = draftRich(OO.uz, 'uz', { code: 'T-0099', fields: { origin: 'Toshkent', destination: 'Dubay', date_from: '2026-12-30', date_to: '2027-01-03', travelers: 2, flight_pref: 'ertalabki reys', hotel: '5 yulduz', budget: '2000 USD' } }, '', kb([[['Tasdiqlash', 'ap:1']]]));
    assert(checkRich(full) === null && full.includes('<b>30-dekabr – 3-yanvar (4 kecha)</b>') && (full.match(/<tr>/g) || []).length === 6 && !full.includes('belgilanmagan'), 'request card: every wish he gave has its row; dates across two months stay in full');
    assert(checkRich('<table compact><tr><td>a</td><td align="right"><b><mark>❓</mark></b></td></tr></table>') === 'rich: a table cell holds only an emoji', 'rule: a table cell with only an emoji is refused by the tests');
    env.RICH = 'off';
  }
  r = await realTrip('2026-11-12', null); show('real fares: no return date');
  assert(lastText().includes('12-noyabr – 13-noyabr') && lastText().includes('1 kecha koʻrsatildi') && lastText().includes('checkin=2026-11-12&amp;checkout=2026-11-13'), 'no return date: hotels and Booking.com for the arrival night, and it says so');
  r = await realTrip('2026-11-13', '2026-11-16'); show('real fares: nearest dates');
  assert(lastText().includes('eng yaqin sanalardagi') && lastText().includes('12-noyabr (-1), 07:40'), 'nothing on his date: the nearest dates, clearly labelled');
  r = await realTrip('2026-12-01', '2026-12-05'); show('real fares: nothing');
  assert(status().status === 'draft' && lastText().includes('topilmadi') && lastKb().includes('"url":"https://www.aviasales.uz/search/TAS0112IST05121?marker=12345') && lastKb().includes(`ed:${r.id}`), 'nothing on Aviasales: said plainly, with a live-search link and "change dates", no invented flights');
  // "Other options" and "cheaper?": never the same list again without a word
  r = await realTrip('2026-11-12', '2026-11-15'); show('real fares: first list');
  const firstList = lastText();
  assert(firstList.includes('HY 271') && firstList.includes('TK 371'), 'first list: his date, then the nearest');
  await tap(`ot:${r.id}`); await cron(); show('other options: nothing else');
  assert(status().status === 'offers' && lastText().includes('boshqa reys topilmadi') && lastText().includes('HY 271'), 'other options, none left: said plainly, the list is shown again');
  await say('arzonroq'); await cron(); show('cheaper: nothing');
  assert(lastText().includes('bundan arzoni topilmadi') && lastText().includes('412 USD'), 'cheaper, none: said plainly with the cheapest price');
  cheapNear = true;
  await say('arzonroq'); await cron(); show('cheaper: a nearby day');
  assert(lastText().includes('Yaqin kunlarda arzonroq') && lastText().includes('PC 101') && lastText().includes('13-noyabr (+1), 22:10') && lastText().includes('300 USD') && !lastText().includes('HY 271'), 'cheaper on a nearby day: shown with its date marked');
  await tap(`ot:${r.id}`); await cron();
  assert(lastText().includes('boshqa reys topilmadi') && lastText().includes('PC 101'), 'after that, other options: nothing new, all flights listed');
  cheapNear = false;
  await tap(`cx:${r.id}`); await tap(`cy:${r.id}`);
  delete env.TRAVELPAYOUTS_TOKEN; delete env.TRAVELPAYOUTS_MARKER;
}

// a failed search is retried once, then he gets a retry button
await say('Istanbul again please, same as before, 23 kg'); const sTrip2 = status().id;
await tap(`ap:${sTrip2}`);
failSearch = 2;
await cron(); advance(2); await cron(); show('search fails twice');
assert(lastText().includes('topa olmadim') && lastKb().includes(`sr:${sTrip2}`), 'after two failures: apology and a retry button');
await tap(`sr:${sTrip2}`); await cron(); show('retry search');
assert(status().status === 'offers', 'retry finds options');
await say('arzonroq variant topib ber'); show('new wish while choosing');
assert(lastText().startsWith('🔎') && /arzonroq/.test(sqlite.prepare('SELECT payload FROM jobs ORDER BY id DESC').get().payload), 'a new wish starts a new search with it');
await cron();
assert(lastSearchPrompt.includes('arzonroq'), 'the search gets his wish');
await tap(`ch:${sTrip2}:1`);
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, caption: 'chiptam', document: { file_id: 'TICKET1', file_name: 'ticket.pdf', mime_type: 'application/pdf', file_size: 30000 } } });
show('his ticket');
assert(status().status === 'booked' && sqlite.prepare('SELECT COUNT(*) c FROM documents WHERE trip_id = ?').get(sTrip2).c === 1, 'sending the ticket saves it and completes the booking');
const tk2 = sqlite.prepare('SELECT * FROM trips WHERE id = ?').get(sTrip2);
assert(tk2.flight_at === Date.UTC(2026, 10, 12, 4, 15) && JSON.parse(tk2.fields).date_to === '2026-11-15' && sent.some((x) => (x.p.text || '').includes('Chiptadan oʻqidim: <b>TK 371</b>')), 'the real flight time is read from the ticket and used for reminders');
// a ticket for a trip booked elsewhere: the bot creates the trip from it
sqlite.prepare(`UPDATE trips SET status = 'done' WHERE status IN ('booked', 'chosen', 'offers', 'sent')`).run();
ticketDepart = '2026-12-20T08:00'; ticketBack = '2026-12-27T19:00';
await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, caption: 'chiptam', photo: [{ file_id: 'TICKETPHOTO', file_size: 80000, width: 900, height: 1200 }] } });
show('ticket for an unknown trip');
const fromTicket = sqlite.prepare('SELECT * FROM trips ORDER BY id DESC').get();
assert(fromTicket.status === 'booked' && fromTicket.flight_at === Date.UTC(2026, 11, 20, 3, 0) && JSON.parse(fromTicket.fields).destination === 'Istanbul' && sqlite.prepare('SELECT COUNT(*) c FROM reminders WHERE trip_id = ?').get(fromTicket.id).c === 2, 'a ticket for a trip booked elsewhere becomes a booked trip with reminders');
env.AGENT_MODE = 'mock';

// never silent: an error gives an apology at once; a cut-off message is caught by the watchdog
sqlite.exec('ALTER TABLE chat_log RENAME TO chat_log_off');
await say('bu xabar xatoga uchraydi');
sqlite.exec('ALTER TABLE chat_log_off RENAME TO chat_log');
assert(lastText().startsWith('Kechirasiz, xabaringizni qayta ishlashda xatolik'), 'an unexpected error: he gets an apology, not silence');
sqlite.prepare('INSERT INTO updates (update_id, ts, chat_id) VALUES (?, ?, ?)').run(999001, Date.now() - 3 * 60e3, 111);
await cron(); show('watchdog');
assert(sent.some((x) => (x.p.text || '').startsWith('Kechirasiz, oxirgi xabaringizga javob bera olmadim')) && sqlite.prepare('SELECT apologized FROM updates WHERE update_id = 999001').get().apologized === 1, 'a message cut off mid-way: the watchdog apologizes (once)');
await cron();
assert(sent.filter((x) => (x.p.text || '').startsWith('Kechirasiz, oxirgi')).length === 1, 'the watchdog apologizes only once');

// access: the owner approves a new person with a button; admins cannot
const tapAs2 = (who, data) => update({ callback_query: { id: 'cq' + updateId, from: { id: who, is_bot: false }, data, message: { message_id: msgId, chat: { id: who } } } });
await tapAs2(222, 'ma:999');
assert(!sqlite.prepare('SELECT 1 FROM members WHERE telegram_id = 999').get() && sent.at(-1).p.text === O.ru.notAllowed, 'an admin cannot give access');
await tap('ma:999'); show('owner gives access');
assert(sqlite.prepare('SELECT username FROM members WHERE telegram_id = 999').get()?.username === 'quvonchbek_test', 'access given, stored with the username');
assert(sent.some((x) => x.p.chat_id === 999 && JSON.stringify(x.p.reply_markup || '').includes('lg:uz')), 'the new person gets the language picker');
await tapAs2(999, 'lg:uz');
await update({ message: { message_id: ++msgId, from: { id: 999, is_bot: false }, chat: { id: 999, type: 'private' }, text: '/today' } });
assert(sent.filter((x) => x.p.chat_id === 999).at(-1).p.text.includes('rejalar yoʻq'), 'the new person uses the assistant (own empty calendar)');
await update({ message: { message_id: ++msgId, from: { id: 999, is_bot: false }, chat: { id: 999, type: 'private' }, text: '/log' } });
assert(sent.filter((x) => x.p.chat_id === 999).at(-1).p.text === O.uz.unknownCmd, 'but has no maintenance commands');
await say('/users'); show('/users');
assert(lastText().includes('@quvonchbek_test') && lastKb().includes('mr:999'), '/users lists approved people with a remove button');
await tap('mr:999');
assert(!sqlite.prepare('SELECT 1 FROM members WHERE telegram_id = 999').get(), 'removed');
n0 = sent.length;
await update({ message: { message_id: ++msgId, from: { id: 999, is_bot: false }, chat: { id: 999, type: 'private' }, text: 'salom' } });
assert(sent.slice(n0).some((x) => x.p.chat_id === 999 && x.p.text.includes('shaxsiy yordamchi')), 'after removal they are a stranger again');

// a place that does not exist is questioned
await say('Idinga ketmoqchimana'); show('an unknown place');
assert(status().status === 'collecting' && lastText().includes('«Idin» degan shaharni topa olmadim'), 'a place that does not exist is questioned, not accepted');
await say('Guanjovga');
assert(status().status === 'draft' && lastText().includes('Guanchjou') && !lastText().includes('topa olmadim'), 'the corrected city clears the question');
await say('/cancel'); await tap(`cy:${status().id}`);
// real case: an exact day from an earlier message must not survive a switch to approximate dates
await say('Idinga ketmoqchimana');
await say('Guanchjouga oy oʻrtalarida, qaysi kuni arzon boʻlsa');
{ const f = JSON.parse(sqlite.prepare('SELECT fields FROM trips WHERE id = ?').get(status().id).fields);
  assert(f.destination === 'Guanchjou' && f.date_flex && !f.date_from && !f.destination_unknown, 'approximate dates replace an exact day given earlier'); }
await say('/cancel'); await tap(`cy:${status().id}`);

// real case (seen once with the real Gemini): he gives an exact date and the reading comes back without it: read once more
{ const n = geminiCalls.filter((c) => c === 'parseRequest').length;
  await say(`Parijga ${localISO(9)} kuni, 2 kishi, bir tomonga`); show('a date left out by the first reading');
  const f = JSON.parse(sqlite.prepare('SELECT fields FROM trips WHERE id = ?').get(status().id).fields);
  assert(geminiCalls.filter((c) => c === 'parseRequest').length === n + 2 && f.date_from === localISO(9) && f.one_way === true && f.travelers === 2 && status().status === 'draft',
    'a written date missing from the reading: the message is read once more and the date is kept');
  await say('/cancel'); await tap(`cy:${status().id}`);
  // a message with no date in it is read once, as before
  const m = geminiCalls.filter((c) => c === 'parseRequest').length;
  await say('Idinga ketmoqchimana');
  assert(geminiCalls.filter((c) => c === 'parseRequest').length === m + 1, 'a message without a date is read once');
  await say('/cancel'); await tap(`cy:${status().id}`);
  // both readings without the date: he is asked "when", with no third call and no error
  parijBlind = true; const k = geminiCalls.filter((c) => c === 'parseRequest').length;
  await say('Parijga 04.02 kuni');
  assert(geminiCalls.filter((c) => c === 'parseRequest').length === k + 2 && status().status === 'collecting' && lastText().includes('❓'), 'still no date after the second reading: he is asked, nothing invented');
  parijBlind = false; await say('/cancel'); await tap(`cy:${status().id}`); }

// a country instead of a city (real case: "ertaga Xitoyga"): city buttons; "show the flights" starts the search
await say('ertaga Xitoyga uchishim kerak, taqdimotga'); show('country instead of a city');
const cnTrip = status().id;
assert(status().status === 'collecting' && lastText().includes('qaysi shaharga') && lastKb().includes(`dc:${cnTrip}:0`) && lastKb().includes('📍 Pekin'), 'a country: the bot asks which city, with buttons for the main ones');
assert(lastText().includes(O.uz.cityHint) && JSON.parse(lastKb()).inline_keyboard[0].length === 2 && lastKb().includes(`dco:${cnTrip}`), 'cities two per row, plus "other city"');
await tap(`dco:${cnTrip}`);
assert(lastText() === O.uz.cityTypeAsk, '"other city" asks him to type it');
await say('asdfgh'); show('random answer to "which city"');
assert(lastText().startsWith(O.uz.notUnderstood) && lastKb().includes(`dc:${cnTrip}:0`) && status().status === 'collecting', 'a random answer: "did not understand" and the city question again, not the off-topic text');
await say('nihao');
assert(lastText().startsWith('Ni hao!') && lastKb().includes(`dc:${cnTrip}:1`) && JSON.parse(sqlite.prepare('SELECT fields FROM trips WHERE id = ?').get(cnTrip).fields).destination === 'Xitoy', 'a greeting is not taken as a city: the question stays, with the buttons');
await tap(`dc:${cnTrip}:0`); show('city chosen');
const cnFields = JSON.parse(sqlite.prepare('SELECT fields FROM trips WHERE id = ?').get(cnTrip).fields);
assert(status().status === 'draft' && cnFields.destination === 'Pekin' && cnFields.destination_iata === 'BJS' && lastKb().includes(`ap:${cnTrip}`), 'one tap sets the city and its airport code');
await say('reyslar roʻyxatini ber'); show('"show me the flights"');
assert(status().status === 'sent', '"reyslar roʻyxatini ber" on a complete request starts the search (no repeated card)');
await say('/cancel'); await tap(`cy:${cnTrip}`);

// a booked trip after its flight (real case: flight 9 Nov, stay 10-13 Nov): no daily "trip" line in the brief or
// agenda; "I already flew" closes it instead of offering to cancel
const finIns = sqlite.prepare(`INSERT INTO trips (owner_id, status, fields, offers, chosen, flight_at, done_at, created_at, updated_at) VALUES (111, 'booked', ?, ?, 0, ?, ?, ?, ?)`)
  .run(JSON.stringify({ origin: 'Germaniya', destination: 'Saudiya Arabistoni', date_from: localISO(4), date_to: localISO(6) }),
    JSON.stringify([{ label: '1-variant', airline: 'Pegasus', outbound: '14:30 → 01:25', refund: 'none' }]), localMs(3, '14:30'), localMs(7, '00:00'), NOW, NOW);
const finTrip = Number(finIns.lastInsertRowid);
const dayAfterFlight = localMs(4, '08:00'); // computed before the clock moves (localMs is relative to NOW)
NOW = dayAfterFlight; await cron();
await say('/today'); show('day after the flight: /today');
assert(!lastText().includes('Saudiya'), 'the day after the flight: nothing about the trip in today\'s plan (no daily "trip" line)');
await tap('ag:w'); show('week during the stay');
assert(!lastText().includes('🧳') && (lastText().match(/Saudiya/g) || []).length === 1 && lastText().includes('🛬 Qaytish: Saudiya'), 'the week view shows only the return day, not every day of the stay');
await tap(`tv:${finTrip}`);
assert(lastKb().includes(`tz:${finTrip}`), 'a booked trip card has "the trip happened" (stop reminders)');
await say('allaqachon uchib keldim, endi eslatmang'); show('"I already flew"');
assert(sqlite.prepare('SELECT status FROM trips WHERE id = ?').get(finTrip).status === 'done' && lastText().includes('yakunlandi') && !lastKb().includes('cy:'), '"I already flew, stop reminding" closes the trip as done, not a cancellation');

// an unbooked request whose dates passed and that nobody touched for a day is closed quietly
const staleIns = sqlite.prepare(`INSERT INTO trips (owner_id, status, fields, offers, chosen, created_at, updated_at) VALUES (111, 'chosen', ?, '[]', 0, ?, ?)`)
  .run(JSON.stringify({ destination: 'Urganch', date_from: localISO(-6), date_to: localISO(-1) }), NOW - 8 * 86400e3, NOW - 8 * 86400e3);
const freshPast = sqlite.prepare(`INSERT INTO trips (owner_id, status, fields, offers, created_at, updated_at) VALUES (111, 'draft', ?, '[]', ?, ?)`)
  .run(JSON.stringify({ destination: 'Samarqand', date_from: localISO(-5) }), NOW, NOW);
await cron();
assert(sqlite.prepare('SELECT status FROM trips WHERE id = ?').get(Number(staleIns.lastInsertRowid)).status === 'cancelled', 'a stale unbooked trip with past dates is closed');
assert(sqlite.prepare('SELECT status FROM trips WHERE id = ?').get(Number(freshPast.lastInsertRowid)).status === 'draft', 'a request he is working on right now is left alone even with a past date');
// cancelling in search mode: no "I told the agent"
env.AGENT_MODE = 'search';
sqlite.prepare(`UPDATE trips SET status = 'offers' WHERE id = ?`).run(Number(freshPast.lastInsertRowid));
await tap(`tx:${Number(freshPast.lastInsertRowid)}`); await tap(`cy:${Number(freshPast.lastInsertRowid)}`);
assert(lastText().includes('bekor qilindi') && !lastText().includes('Agentga'), 'search mode: cancelling does not claim to have told an agent');
env.AGENT_MODE = 'mock';

// invite by username: access the moment they write, no waiting for the owner
await say('/invite @Quvonch_Test');
assert(lastText().startsWith('✅ @Quvonch_Test is invited'), 'the owner invites a username');
await update({ message: { message_id: ++msgId, from: { id: 777, is_bot: false, first_name: 'Quvonchbek', username: 'quvonch_test' }, chat: { id: 777, type: 'private' }, text: 'salom' } });
show('invited person writes');
assert(sqlite.prepare('SELECT 1 FROM members WHERE telegram_id = 777').get() && !sqlite.prepare('SELECT 1 FROM invites').get(), 'their first message gives access (username case does not matter)');
assert(sent.some((x) => x.p.chat_id === 777 && JSON.stringify(x.p.reply_markup || '').includes('lg:uz')) && !sent.some((x) => x.p.chat_id === 777 && (x.p.text || '').includes('shaxsiy yordamchi')), 'they get the language picker, not the stranger message');
assert(sent.some((x) => x.p.chat_id === '111' && (x.p.text || '').includes('@quvonch_test (ID <code>777</code>) joined')), 'the owner is told they joined');
await update({ message: { message_id: ++msgId, from: { id: 778, is_bot: false, username: 'someone_else' }, chat: { id: 778, type: 'private' }, text: 'hi' } });
assert(!sqlite.prepare('SELECT 1 FROM members WHERE telegram_id = 778').get(), 'other usernames are not let in');
n0 = sent.length;
await update({ message: { message_id: ++msgId, from: { id: 222, is_bot: false }, chat: { id: 222, type: 'private' }, text: '/invite @x_someone' } });
assert(!sqlite.prepare('SELECT 1 FROM invites').get(), 'admins cannot invite');

// Aviasales link and fares
assert(aviasalesUrl({}, { origin_iata: 'TAS', destination_iata: 'IST', date_from: '2026-11-12', date_to: '2026-11-15', travelers: 1 }) === 'https://www.aviasales.uz/search/TAS1211IST15111', 'Aviasales search link format');
assert(aviasalesUrl({}, { destination_iata: 'DXB', date_from: '2026-12-01', one_way: true, travelers: 2 }) === 'https://www.aviasales.uz/search/TAS0112DXB2', 'Aviasales one-way link for 2 adults');
const flexFares = await fetchFares({ TRAVELPAYOUTS_TOKEN: 't' }, { origin_iata: 'TAS', destination_iata: 'IST', date_flex: 'noyabr oʻrtalari', window_from: '2026-11-10', window_to: '2026-11-20' });
assert(lastFaresQuery.get('departure_at') === '2026-11' && flexFares.length === 2 && flexFares[0].price === 412 && flexFares[0].link === 'https://www.aviasales.uz/search/TAS1211IST15111?t=HY1', 'flexible dates: month search, kept to his window');
assert((await fetchFares({}, { destination_iata: 'IST', date_from: '2026-11-12' })).length === 0, 'no token: no fare lookup');
const nearFares = await fetchFares({ TRAVELPAYOUTS_TOKEN: 't' }, { origin_iata: 'TAS', destination_iata: 'IST', date_from: '2026-11-13', date_to: '2026-11-16' });
assert(nearFares.length === 2 && nearFares[0].depart === '2026-11-12T07:40' && nearFares[1].depart === '2026-11-14T09:15', 'exact dates: fares for those dates or the closest ones (±3 days)');

// ---------- audit fixes: races, stale buttons, outdated results ----------
{
  env.AGENT_MODE = 'search';
  sqlite.prepare(`UPDATE trips SET status = 'done' WHERE status IN ('collecting', 'draft', 'sent', 'offers', 'chosen', 'booked')`).run();
  // a double tap on "approve" queues one search
  await say('Istanbul again please, same as before, 23 kg'); const dt = status().id;
  await Promise.all([tap(`ap:${dt}`), tap(`ap:${dt}`)]);
  assert(sqlite.prepare(`SELECT COUNT(*) c FROM jobs WHERE kind = 'search_offers' AND trip_id = ? AND done_at IS NULL`).get(dt).c === 1 && !sent.slice(-4).some((x) => /Kechirasiz, xabaringizni/.test(x.p.text || '')), 'a double tap on approve: one search, no error');
  // cancelled while searching: the late result is dropped
  const { runSearch } = await import('../src/search.js');
  const job = sqlite.prepare(`SELECT * FROM jobs WHERE trip_id = ? AND done_at IS NULL`).get(dt);
  sqlite.prepare('UPDATE jobs SET done_at = 1 WHERE id = ?').run(job.id);
  const late = runSearch(env, job);
  sqlite.prepare(`UPDATE trips SET status = 'cancelled' WHERE id = ?`).run(dt);
  await late; await settle();
  assert(sqlite.prepare('SELECT status FROM trips WHERE id = ?').get(dt).status === 'cancelled', 'a search that finishes after he cancelled does not bring the trip back');
  // an old option button after a new search
  await say('Istanbul again please, same as before, 23 kg'); const ob = status().id;
  await tap(`ap:${ob}`); await cron();
  const oldBtn = JSON.parse(lastKb()).inline_keyboard[0][0].callback_data;
  assert(/^ch:\d+:0:[0-9a-z]+$/.test(oldBtn), 'option buttons carry the version of the list');
  advance(1); await say('arzonroq variant topib ber'); await cron();
  await tap(oldBtn);
  assert(status().status === 'offers', 'a button from the previous list does not pick from the new one');
  // a flight time typed for a trip that is not booked yet books it, with reminders
  const fresh = JSON.parse(lastKb()).inline_keyboard[0][0].callback_data;
  await tap(fresh);
  assert(status().status === 'chosen', 'the current list still works');
  await tap(`tf:${ob}`); await say('12-noyabr 07:40'); show('flight time on a chosen trip');
  const obRow = sqlite.prepare('SELECT * FROM trips WHERE id = ?').get(ob);
  assert(obRow.status === 'booked' && obRow.done_at > obRow.flight_at && sqlite.prepare('SELECT COUNT(*) c FROM reminders WHERE trip_id = ? AND sent_at IS NULL').get(ob).c === 2, 'a typed flight time books the trip: reminders and an end date');
  // a bad answer in flight-time mode does not trap the next message
  await tap(`tf:${ob}`); await say('kerak emas');
  assert(lastKb().includes(`tf:${ob}`) && mode() === null, 'flight time not understood: a button to try again, no trap');
  // the document button checks the owner
  const docId = sqlite.prepare('INSERT INTO documents (trip_id, name, file_id, created_at) VALUES (?, ?, ?, ?)').run(ob, 'x.pdf', 'SECRETFILE', Date.now()).lastInsertRowid;
  n0 = sent.length;
  await update({ callback_query: { id: 'cqx', from: { id: 222, is_bot: false }, data: `doc:${docId}`, message: { message_id: msgId, chat: { id: 222 } } } });
  assert(!sent.slice(n0).some((x) => x.method === 'sendDocument'), "one user cannot open another user's document");
  // a ticket for another destination becomes its own trip, the booked one is untouched
  ticketDepart = '2027-01-10T08:00'; ticketBack = '2027-01-14T19:00';
  ticketMisses = 1; const tc = geminiCalls.filter((c) => c === 'parseTicket').length; // real case: the first reading found no flights on a clear ticket
  await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, caption: 'chiptam', document: { file_id: 'TICKET9', file_name: 't9.pdf', mime_type: 'application/pdf', file_size: 30000 } } });
  assert(geminiCalls.filter((c) => c === 'parseTicket').length === tc + 2 && !lastText().includes(O.uz.ticketNoTrip), 'a ticket read as "no flights" is read once more, and the second reading is used');
  assert(sqlite.prepare('SELECT flight_at FROM trips WHERE id = ?').get(ob).flight_at === obRow.flight_at && status().id !== ob && status().status === 'booked', "a ticket that matches none of his trips does not change the booked one");
  env.AGENT_MODE = 'mock';
}
// a new request replaces an unfinished one, so a late search for the old one cannot appear under it
{
  env.AGENT_MODE = 'search';
  sqlite.prepare(`UPDATE trips SET status = 'done' WHERE status IN ('collecting', 'draft', 'sent', 'offers', 'chosen', 'booked')`).run();
  await say('Istanbul again please, same as before, 23 kg'); const oldT = status().id;
  await tap(`ap:${oldT}`); await cron();
  await say('Moskvaga bir tomonga, 20-noyabr');
  assert(sqlite.prepare('SELECT status FROM trips WHERE id = ?').get(oldT).status === 'cancelled' && status().id !== oldT, 'a new trip request replaces the unfinished one (its search stops)');
  // a search that ended with no result and no message: the watchdog offers a retry
  const lostT = status().id;
  sqlite.prepare(`UPDATE trips SET status = 'sent', sent_at = ?, sla_reminded = 0 WHERE id = ?`).run(Date.now() - 7 * 60e3, lostT);
  sqlite.prepare('UPDATE jobs SET done_at = 1 WHERE trip_id = ? AND done_at IS NULL').run(lostT);
  await cron();
  assert(lastKb().includes(`sr:${lostT}`) && lastText().includes('topa olmadim'), 'a search lost without a message: apology with a retry button');
  n0 = sent.length; await cron();
  assert(!sent.slice(n0).some((x) => (x.p.text || '').includes('topa olmadim')), 'the lost-search apology is sent once');
  env.AGENT_MODE = 'mock';
}
// the same flight three times (one fare that day) is shown once, with the search's note
{
  env.AGENT_MODE = 'search';
  sqlite.prepare(`UPDATE trips SET status = 'done' WHERE status IN ('collecting', 'draft', 'sent', 'offers', 'chosen', 'booked')`).run();
  await say('Istanbul again please, same as before, 23 kg'); const du = status().id;
  dupOffers = true; await tap(`ap:${du}`); await cron(); dupOffers = false; show('duplicate options');
  assert(status().status === 'offers' && JSON.parse(sqlite.prepare('SELECT offers FROM trips WHERE id = ?').get(du).offers).length === 1 && lastText().includes('Bu kuni faqat bitta reys bor') && lastText().startsWith('<b>1 ta variant'), 'identical options are shown once, with the note');
  env.AGENT_MODE = 'mock';
}
// a ticket with the return flight's time zone: reminders for the return too, at the right time
{
  env.AGENT_MODE = 'search';
  sqlite.prepare(`UPDATE trips SET status = 'done' WHERE status IN ('collecting', 'draft', 'sent', 'offers', 'chosen', 'booked')`).run();
  ticketTz = true; ticketDepart = '2027-02-10T08:00'; ticketBack = '2027-02-14T19:30';
  await update({ message: { message_id: ++msgId, from: owner, chat: { id: 111, type: 'private' }, caption: 'chiptam', document: { file_id: 'TICKETTZ', file_name: 'tz.pdf', mime_type: 'application/pdf', file_size: 30000 } } });
  ticketTz = false;
  const tzTrip = status().id;
  const rems = sqlite.prepare('SELECT type, due_at FROM reminders WHERE trip_id = ? ORDER BY due_at').all(tzTrip);
  const leaveBack = rems.find((r) => r.type === 'leave_back');
  assert(rems.length === 4 && leaveBack && leaveBack.due_at === Date.UTC(2027, 1, 14, 13, 30), 'return flight reminders, timed in the departure city (Istanbul 19:30 = 16:30 UTC, 3 h before)');
  NOW = leaveBack.due_at + 30e3; n0 = sent.length; await cron();
  assert(sent.slice(n0).some((x) => /Istanbul → Toshkent/.test(x.p.text || '') && /19:30/.test(x.p.text)), 'the return reminder shows the way home and the local departure time');
  env.AGENT_MODE = 'mock';
}
// cron runs that overlap send a reminder once
{
  const { secretaryChecks, nextDue: nd, addEvent } = await import('../src/secretary.js');
  sqlite.prepare('INSERT INTO user_reminders (owner_id, text, due_at, repeat, created_at) VALUES (?, ?, ?, ?, ?)').run(111, 'Bir marta', Date.now() - 1000, 'none', Date.now());
  sqlite.prepare('INSERT INTO user_reminders (owner_id, text, due_at, repeat, anchor_day, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(111, 'Har oy', Date.now() - 1000, 'monthly', 31, Date.now());
  n0 = sent.length;
  await Promise.all([secretaryChecks(env), secretaryChecks(env)]);
  assert(sent.slice(n0).filter((x) => /Bir marta/.test(x.p.text || '')).length === 1 && sent.slice(n0).filter((x) => /Har oy/.test(x.p.text || '')).length === 1, 'overlapping cron runs: each reminder is sent once');
  const tzE2 = { TZ_OFFSET_MIN: '300' };
  const feb = nd(tzE2, Date.parse('2027-01-31T04:00:00Z'), 'monthly', 31);
  assert(feb === Date.parse('2027-02-28T04:00:00Z') && nd(tzE2, feb, 'monthly', 31) === Date.parse('2027-03-31T04:00:00Z'), 'monthly on the 31st: Feb 28, then back to Mar 31');
  // a snooze tapped twice adds one reminder
  const rid = sqlite.prepare(`SELECT id FROM user_reminders WHERE text = 'Bir marta'`).get().id;
  const before = sqlite.prepare('SELECT COUNT(*) c FROM user_reminders').get().c;
  const snoozeMsg = ++msgId;
  const tapMsg = () => update({ callback_query: { id: 'cq' + updateId, from: owner, data: `rs:${rid}:15`, message: { message_id: snoozeMsg, chat: { id: 111 } } } });
  await tapMsg(); await tapMsg();
  assert(sqlite.prepare('SELECT COUNT(*) c FROM user_reminders').get().c === before + 1, 'a snooze tapped twice snoozes once');
  // an event in the past is questioned; a soon one gets its heads-up at once
  const L0 = O.uz;
  const y = new Date(Date.now() + 5 * 3600e3 - 86400e3).toISOString().slice(0, 10);
  assert((await addEvent(env, 111, 111, L0, 'uz', { ev_title: 'Eski', ev_date: y, ev_time: '10:00' })) === false, 'an event in the past is not saved');
  const soon = new Date(Date.now() + 5 * 3600e3 + 10 * 60e3);
  await addEvent(env, 111, 111, L0, 'uz', { ev_title: 'Tezda', ev_date: soon.toISOString().slice(0, 10), ev_time: soon.toISOString().slice(11, 16) });
  n0 = sent.length; await secretaryChecks(env);
  assert(sent.slice(n0).some((x) => /Tezda/.test(x.p.text || '') && /daqiqadan keyin/.test(x.p.text)), 'an event added 10 minutes ahead still gets a heads-up');
}
// long text is split safely; .ics lines are folded
{
  const { splitText } = await import('../src/telegram.js');
  const parts = splitText('a &amp; b '.repeat(1000), 3900);
  assert(parts.every((p) => p.length <= 3900 && !/&[a-z]*$/.test(p)), 'long messages are never cut inside an HTML entity');
  // a long list of cards: a card open at the cut is closed there and opened again, so every part is valid on its own
  const { checkTelegram } = await import('./telegram-rules.mjs');
  const cards = 'Sarlavha\n' + Array.from({ length: 60 }, (_, i) => `<blockquote><b>${i + 1}-variant</b>\n${'x'.repeat(90)}\n<a href="https://a.example/?a=1&amp;b=2">havola</a></blockquote>`).join('\n');
  const cp = splitText(cards, 3900);
  assert(cp.length > 1 && cp.every((x) => checkTelegram('sendMessage', { text: x, parse_mode: 'HTML' }) === null) && cp.join('').split('variant').length === cards.split('variant').length,
    'a long message of cards is split into parts Telegram accepts, with nothing lost');
  const { eventIcs } = await import('../src/files.js');
  const ics = new TextDecoder().decode(eventIcs({ id: 9, title: 'Juda uzun nomli uchrashuv '.repeat(6), start_at: Date.now(), all_day: 0 }, 18e6));
  assert(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), '.ics lines are folded to 75 octets');
  const fares2 = await fetchFares({ TRAVELPAYOUTS_TOKEN: 't' }, { origin_iata: 'TAS', destination_iata: 'IST', date_from: '2026-11-12', date_to: '2026-11-15', travelers: 2 });
  assert(fares2[0].price === 412 && fares2[0].price_total === 824, 'Aviasales prices are per person: the total is for all travelers');
}

// error alerts: passing glitches are only logged; repeated ones give one warning; real errors alert at once
const { reportError } = await import('../src/flow.js');
const alerts = () => sent.filter((x) => /Bot (error|warning)/.test(x.p.text || '')).length;
let a0 = alerts();
await reportError(env, new Error('D1_ERROR: Network connection lost.'), 'cron checks');
assert(alerts() === a0, 'a single D1 network blip does not alert anyone');
await reportError(env, new Error('Gemini gemini-4-hydrogen timed out after 25 s'), 'routeMessage');
await reportError(env, new Error('D1_ERROR: Network connection lost.'), 'cron checks');
await reportError(env, new Error('D1_ERROR: Network connection lost.'), 'cron checks');
assert(alerts() === a0 + 1 && sent.at(-1).p.chat_id === '111', 'repeated glitches: one warning, to the alert list only');
a0 = alerts();
await reportError(env, new Error('TypeError: x is undefined'), 'update 1');
assert(alerts() === a0 + 1, 'a real error alerts at once');

a0 = alerts();
await reportError(env, new Error('Gemini gemini-4-hydrogen HTTP 402: {"error":{"message":"Your prepayment credits are depleted."}}'), 'routeMessage');
await reportError(env, new Error('Gemini gemini-4-hydrogen HTTP 402: {"error":{"message":"Your prepayment credits are depleted."}}'), 'routeMessage');
assert(alerts() === a0 && sent.filter((x) => /Gemini credit has run out/.test(x.p.text || '')).length === 1, 'Gemini out of credit: one clear alert an hour, not one per message');

// The daily self-check: live fares, the archive and Gemini. A failure alerts the maintainer, once.
{
  env.TRAVELPAYOUTS_TOKEN = 'tp-test'; env.SELF_CHECK = 'on'; anyDateFares = true; env.PICTURES = 'on'; env.toPng = nodePng;
  await say('/health'); show('/health');
  assert(/pictures[\s\S]*ok: \d+ KB/.test(lastText()), '/health draws a picture too');
  env.PICTURES = 'off'; delete env.toPng;
  assert(lastText().includes('All checks passed') && lastText().includes('Tashkent–Istanbul') && lastText().includes('read back identical') && lastText().includes('gemini'), '/health: flights, archive and Gemini are checked');
  const healthRuns = () => sqlite.prepare(`SELECT COUNT(*) c FROM events WHERE action = 'health' AND actor = 'cron' AND detail NOT LIKE 'started%'`).get().c;
  const h0 = healthRuns();
  await cron();
  assert(healthRuns() === h0, 'checked a moment ago: the cron does not repeat it');
  advance(27 * 60); faresDown = true; a0 = alerts();
  await cron(); await cron();
  assert(healthRuns() === h0 + 1 && alerts() === a0 + 1 && /daily self-check failed: flights Tashkent–Istanbul: Aviasales fares HTTP 401|daily self-check failed: flights Tashkent–Istanbul/.test(sent.filter((x) => x.method === 'sendMessage').at(-1).p.text), 'a day later it runs once; a dead Aviasales token alerts the maintainer');
  assert(sqlite.prepare('SELECT COUNT(*) c FROM inbox_files WHERE inbox_id = -1').get().c === 0, 'the test file is removed');
  // A new version of the Worker checks itself once, right after it is deployed.
  faresDown = false;
  const h1 = healthRuns();
  env.CF_VERSION_METADATA = { id: 'version-2' };
  await cron(); await cron();
  assert(healthRuns() === h1 + 1 && sqlite.prepare(`SELECT detail FROM events WHERE action = 'health' ORDER BY id DESC`).get().detail.includes('"version":"version-2"'), 'a newly deployed version checks itself once');
  delete env.CF_VERSION_METADATA;
  faresDown = false; anyDateFares = false; env.SELF_CHECK = 'off'; delete env.TRAVELPAYOUTS_TOKEN;
}
assert(tgErrors.length === 0, 'Telegram would accept every message' + (tgErrors.length ? ': ' + tgErrors.join(' | ') : ''));

console.log('\nGemini calls:', geminiCalls.join(', '));
Date.now = realNow;
