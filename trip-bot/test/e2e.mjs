// End-to-end run of the real bot code, to be read by a person: every reply is written to a phone-style HTML transcript.
//   real Gemini            (GEMINI_API_KEY)
//   real Telegram, if TG_REAL=1 with TELEGRAM_TOKEN and OWNER_ID: each message and upload is really sent to the
//                          maintainer's chat (silently), Telegram's verdict is recorded, and it is deleted at once
//   flight fares           the real API if TRAVELPAYOUTS_TOKEN is set, else fares shaped like the real ones
//   SQLite as D1, and a clock that can be moved forward (reminders, the morning brief)
//
//   GEMINI_API_KEY=... [TG_REAL=1 TELEGRAM_TOKEN=... OWNER_ID=...] node test/e2e.mjs <assets-dir> <out-dir> [only]
// assets-dir: year2027.jpg (a marked calendar), plan.docx, plan.xlsx, plan.pptx, voice.ogg (any that exist are used).

import Database from 'better-sqlite3';
import fs from 'node:fs';
import worker from '../src/index.js';
import { tinyPdf } from '../src/files.js';
import { checkTelegram } from './telegram-rules.mjs';

const [assets = '.', outDir = '.', only = ''] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
if (!process.env.GEMINI_API_KEY) { console.error('Set GEMINI_API_KEY'); process.exit(1); }
import { nodePng } from './png-node.mjs';
// Real sends go to the maintainer written in wrangler.toml, never to an OWNER_ID from the environment: on 2026-12-17 a
// session's OWNER_ID turned out to be a user's ID, and every "maintainer" test message had gone to that person.
const MAINTAINER = /^OWNER_ID\s*=\s*"(\d+)"/m.exec(fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'))?.[1];
const REAL_TG = process.env.TG_REAL === '1' && process.env.TELEGRAM_TOKEN && MAINTAINER;
const asset = (name) => (fs.existsSync(`${assets}/${name}`) ? new Uint8Array(fs.readFileSync(`${assets}/${name}`)) : null);

// ---------- clock ----------
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const localNow = () => new Date(Date.now() + 5 * 3600e3);
const iso = (days = 0) => new Date(Date.now() + 5 * 3600e3 + days * 864e5).toISOString().slice(0, 10);

// ---------- D1 ----------
const sqlite = new Database(':memory:');
sqlite.exec(fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const unblob = (row) => { if (row) for (const k in row) if (Buffer.isBuffer(row[k])) row[k] = [...row[k]]; return row; };
class Stmt {
  constructor(sql) { this.sql = sql; this.args = []; }
  bind(...a) { this.args = a.map((x) => (x instanceof Uint8Array ? Buffer.from(x) : x)); return this; }
  async first() { return unblob(sqlite.prepare(this.sql).get(...this.args)) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args).map(unblob) }; }
  async run() { const r = sqlite.prepare(this.sql).run(...this.args); return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }; }
}
const ME = 111;
const env = {
  DB: { prepare: (s) => new Stmt(s) },
  OWNER_ID: String(ME), ADMIN_ID: '', AGENT_MODE: 'search', AGENT_LANG: 'uz', SELF_CHECK: 'off',
  GEMINI_MODEL: 'gemini-4-hydrogen', AGENT_SLA_MIN: '240', NUDGE_MIN: '120', TZ_OFFSET_MIN: '300', BRIEF_HOUR: '8',
  TELEGRAM_TOKEN: 'TOKEN', GEMINI_API_KEY: process.env.GEMINI_API_KEY, WEBHOOK_SECRET: 'sec', PUBLIC_URL: 'https://bot.example',
  TRAVELPAYOUTS_TOKEN: process.env.TRAVELPAYOUTS_TOKEN || 'stub', TRAVELPAYOUTS_MARKER: '800005',
  PASSPORT_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
  toPng: nodePng, // the same drawing library as the Worker
  PICTURES: process.env.PICTURES || 'off', RICH: process.env.RICH || 'on', // as live
};

// ---------- fares shaped like the real API's (used when there is no token here) ----------
const FLIGHTS = [ // airline, number, departs, minutes, stops, price per person, return departs
  ['C6', '301', '10:55', 335, 0, 161, '16:00'], ['HH', '575', '05:05', 320, 0, 186, '10:00'], ['HY', '273', '16:50', 320, 0, 201, '12:30'],
  ['TK', '369', '02:50', 315, 0, 248, '19:30'], ['FZ', '1946', '04:20', 560, 1, 139, '23:10'],
];
function stubFares(q) {
  const out = q.get('departure_at'), back = q.get('return_at'), oneWay = q.get('one_way') === 'true';
  if (q.get('destination') === 'ZZZ') return [];
  const days = out.length === 7 ? [9, 10, 14, 17, 21].map((d) => `${out}-${String(d).padStart(2, '0')}`) : [out];
  const rows = [];
  for (const [i, day] of days.entries()) {
    for (const [a, n, dep, min, stops, price, ret] of FLIGHTS.slice(0, out.length === 7 ? 2 : 5)) {
      const backDay = oneWay ? null : back && back.length === 10 ? back : new Date(Date.parse(day) + 4 * 864e5).toISOString().slice(0, 10);
      rows.push({ origin: q.get('origin'), destination: q.get('destination'), price: price + i * 7, airline: a, flight_number: n,
        departure_at: `${day}T${dep}:00+05:00`, return_at: backDay ? `${backDay}T${ret}:00+03:00` : null, transfers: stops, return_transfers: 0, duration_to: min, duration_back: min - 20,
        link: `/search/${q.get('origin')}${day.slice(8)}${day.slice(5, 7)}${q.get('destination')}${backDay ? backDay.slice(8) + backDay.slice(5, 7) : ''}1?t=${a}${n}` });
    }
  }
  return rows.sort((x, y) => x.price - y.price);
}

// ---------- Telegram: real (validated and deleted) or checked against the rules ----------
const realFetch = globalThis.fetch;
const files = {};
const sent = [], tgErrors = [], realStats = { sent: 0, failed: 0, entities: 0 };
let msgId = 1000, geminiMs = 0, geminiCalls = 0, lastRealSend = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function realSend(method, makeBody) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = 1100 - (realNow() - lastRealSend);
    if (wait > 0) await sleep(wait);
    lastRealSend = realNow();
    const r = await realFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/${method}`, makeBody());
    const j = await r.json();
    if (!j.ok && j.parameters?.retry_after) { await sleep((j.parameters.retry_after + 1) * 1000); continue; }
    if (j.ok && j.result?.message_id) {
      realStats.sent++; realStats.entities += (j.result.entities || j.result.caption_entities || []).length;
      realFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/deleteMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: MAINTAINER, message_id: j.result.message_id }) }).catch(() => {});
    } else if (!j.ok) realStats.failed++;
    return j;
  }
  return { ok: false, description: 'rate limited' };
}
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('generativelanguage.googleapis.com')) { const t = realNow(); const r = await realFetch(url, init); geminiMs += realNow() - t; geminiCalls++; return r; }
  if (url.startsWith('https://api.travelpayouts.com/')) {
    if (process.env.TRAVELPAYOUTS_TOKEN) return realFetch(url, init);
    return new Response(JSON.stringify({ success: true, data: stubFares(new URL(url).searchParams) }));
  }
  if (url.startsWith('https://api.telegram.org/file/')) return new Response(files[decodeURIComponent(url.split('/').pop())] || new Uint8Array([1, 2, 3]));
  const method = url.split('/').pop();
  const form = init.body instanceof FormData;
  const p = form ? Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `<file ${v.name} ${v.size}B ${v.type}>`])) : JSON.parse(init.body || '{}');
  const rec = { method, p, at: Date.now() };
  if (form && method === 'sendPhoto') rec.img = Buffer.from(await init.body.get('photo').arrayBuffer()).toString('base64'); // shown in the transcript
  sent.push(rec);
  const problem = checkTelegram(method, p);
  if (problem) { tgErrors.push(`rules: ${method}: ${problem}`); rec.problem = problem; }
  // Real Telegram for everything that carries content. Bottom keyboards and menus are left out (they would change the maintainer's own chat).
  const toMaintainer = !form && typeof p.reply_markup === 'object' && p.reply_markup?.keyboard;
  if (REAL_TG && (method === 'sendMessage' || method === 'sendRichMessage' || form)) {
    const j = await realSend(method, () => {
      if (form) {
        const fd = new FormData();
        for (const [k, v] of init.body.entries()) {
          if (k === 'reply_markup' && JSON.parse(v).keyboard) continue; // a bottom keyboard would change the maintainer's own chat
          fd.append(k, k === 'chat_id' ? MAINTAINER : v, ...(typeof v === 'string' ? [] : [v.name]));
        }
        fd.append('disable_notification', 'true');
        return { method: 'POST', body: fd };
      }
      const q = { ...p, chat_id: MAINTAINER, disable_notification: true };
      if (toMaintainer) delete q.reply_markup;
      return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(q) };
    });
    rec.real = j.ok ? 'accepted' : j.description;
    if (!j.ok) { tgErrors.push(`REAL TELEGRAM: ${method}: ${j.description} :: ${String(p.text || p.caption || '').slice(0, 160)}`); return new Response(JSON.stringify(j)); }
    return new Response(JSON.stringify({ ok: true, result: { ...j.result, message_id: ++msgId, chat: { id: p.chat_id } } }));
  }
  if (problem) return new Response(JSON.stringify({ ok: false, description: 'Bad Request: ' + problem }));
  let result = true;
  if (method === 'sendMessage' || method === 'sendRichMessage') result = { message_id: ++msgId, chat: { id: p.chat_id } };
  if (/^send(Document|Photo|Voice|Audio|Video)/.test(method) || method === 'copyMessage') result = { message_id: ++msgId, document: { file_id: 'FILE_' + msgId } };
  if (method === 'getFile') result = { file_path: encodeURIComponent(p.file_id) };
  if (method === 'getMe') result = { username: 'trip_t_est_bot' };
  return new Response(JSON.stringify({ ok: true, result }));
};

// ---------- driving ----------
let updateId = 1, shown = 0;
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const owner = { id: ME, is_bot: false, first_name: 'Azizbek', language_code: 'uz' };
const steps = [], html = [];
const escH = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function record(label, ms, calls, mine) {
  const route = sqlite.prepare(`SELECT detail FROM events WHERE action = 'route' ORDER BY id DESC LIMIT 1`).get()?.detail;
  steps.push({ label, ms, calls });
  if (mine != null) html.push(`<div class="me">${mine}</div>`);
  else html.push(`<div class="sys">${escH(label)}</div>`);
  let n = 0;
  for (const s of sent.slice(shown)) {
    if (['answerCallbackQuery', 'editMessageReplyMarkup', 'sendChatAction', 'getFile', 'setMyCommands', 'deleteMessage', 'getWebhookInfo', 'setWebhook'].includes(s.method)) continue;
    n++;
    const rm = typeof s.p.reply_markup === 'string' ? JSON.parse(s.p.reply_markup) : s.p.reply_markup;
    const rows = (rm?.inline_keyboard || []).map((r) => `<div class="row">${r.map((b) => `<span class="btn${b.url ? ' url' : ''}${b.style ? ' ' + b.style : ''}" title="${escH(b.url || b.callback_data || '')}">${escH(b.text)}${b.url ? ' ↗' : ''}</span>`).join('')}</div>`).join('');
    const kbd = (rm?.keyboard || []).map((r) => r.map((b) => `<span class="kbd">${escH(b.text)}</span>`).join('')).join('');
    const rich = s.p.rich_message?.html?.replace(/<tg-button-row[^>]*>/g, '<div class="row">').replace(/<\/tg-button-row>/g, '</div>').replace(/<tg-button type="\w+"(?: style="(\w+)")?[^>]*?(url="[^"]*")?>/g, (m, st, u) => `<span class="btn in${st ? ' ' + st : ''}${u ? ' url' : ''}">`).replace(/<\/tg-button>/g, '</span>');
    const body = rich ? `<div class="rich">${rich}</div>` : s.img ? `<img class="pic" src="data:image/png;base64,${s.img}">${s.p.caption ? '<div>' + String(s.p.caption).replace(/\n/g, '<br>') + '</div>' : ''}` : s.p.text != null ? String(s.p.text).replace(/\n/g, '<br>') : `<i>📎 ${escH(s.method)} ${escH(String(s.p.document || s.p.photo || s.p.from_chat_id || ''))}</i>${s.p.caption ? '<br>' + String(s.p.caption).replace(/\n/g, '<br>') : ''}`;
    const to = String(s.p.chat_id) === String(ME) ? '' : `<div class="to">to ${escH(s.p.chat_id)}</div>`;
    const bad = s.problem || (s.real && s.real !== 'accepted') ? `<div class="bad">${escH(s.problem || s.real)}</div>` : '';
    html.push(`<div class="bot">${to}${body}${rows ? `<div class="kb">${rows}</div>` : ''}${kbd ? `<div class="kbds">${kbd}</div>` : ''}${bad}<div class="meta">${String(s.p.text || s.p.caption || s.p.rich_message?.html || '').length} chars${s.real ? ' · Telegram: ' + escH(s.real) : ''}</div></div>`);
  }
  shown = sent.length;
  console.log(`${(ms / 1000).toFixed(1).padStart(5)}s ${String(calls).padStart(2)}g ${String(n).padStart(2)}msg ${(mine != null && route ? route : '').padEnd(13)} ${label}`);
}
async function step(label, update, mine) {
  const t0 = realNow(), c0 = geminiCalls;
  update.update_id = updateId++;
  const res = await worker.fetch(new Request('https://bot.example/telegram', { method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'sec' }, body: JSON.stringify(update) }), env, ctx);
  if ((await res.text()) !== 'ok') throw new Error('webhook rejected');
  while (pending.length) await pending.shift();
  record(label, realNow() - t0, geminiCalls - c0, mine);
}
async function cron(label = 'cron') {
  const t0 = realNow(), c0 = geminiCalls;
  await worker.scheduled({}, env, ctx);
  while (pending.length) await pending.shift();
  record(`[${label} · ${localNow().toISOString().slice(0, 16).replace('T', ' ')} Tashkent]`, realNow() - t0, geminiCalls - c0, null);
}
const forward = async (min, label) => { offset += min * 60e3; await cron(label || `clock +${min} min`); };
const section = (title) => { html.push(`<h2>${escH(title)}</h2>`); console.log(`\n=== ${title}`); };
const from = (who) => ({ from: who, chat: { id: who.id, type: 'private' } });
const say = (text, who = owner) => step(`» ${text}`, { message: { message_id: ++msgId, ...from(who), text } }, escH(text));
const tap = (data, label = data) => step(`[tap ${label}]`, { callback_query: { id: 'cq' + updateId, from: owner, data, message: { message_id: msgId, chat: { id: ME } } } }, `<span class="tap">👆 ${escH(label)}</span>`);
const sendFile = (kind, id, bytes, extra = {}, caption) => {
  files[id] = bytes;
  const body = kind === 'photo' ? { photo: [{ file_id: id + '_s', file_size: 900, width: 90, height: 60 }, { file_id: id, file_size: bytes.length, width: 1100, height: 760 }] } : { [kind]: { file_id: id, file_size: bytes.length, ...extra } };
  return step(`» [${kind} ${extra.file_name || id}] ${caption || ''}`, { message: { message_id: ++msgId, ...from(owner), ...(caption ? { caption } : {}), ...body } }, `<i>📎 ${escH(kind)} ${escH(extra.file_name || '')}</i>${caption ? '<br>' + escH(caption) : ''}`);
};
const trip = () => sqlite.prepare('SELECT * FROM trips ORDER BY id DESC LIMIT 1').get();
const fields = () => JSON.parse(trip()?.fields || '{}');
// Buttons of the newest message that has any with this prefix (among the last few messages).
const lastButtons = (prefix) => {
  // buttons under a message, under a photo (they arrive as text), or inside a rich message
  const markup = (x) => (x.p.rich_message ? { inline_keyboard: [[...x.p.rich_message.html.matchAll(/<tg-button type="(?:callback_data|url)"[^>]*?(?:data|url)="([^"]*)"/g)].map((m) => ({ callback_data: m[1].replace(/&amp;/g, '&') }))] }
    : typeof x.p.reply_markup === 'string' ? JSON.parse(x.p.reply_markup) : x.p.reply_markup);
  for (const m of sent.filter((x) => isMsg(x) && markup(x)?.inline_keyboard?.flat().length).slice(-4).reverse()) {
    const hit = markup(m).inline_keyboard.flat().map((b) => b.callback_data || b.url).filter((d) => d && d.startsWith(prefix));
    if (hit.length) return hit;
  }
  return [];
};
const isMsg = (x) => ['sendMessage', 'sendPhoto', 'sendRichMessage'].includes(x.method);
const lastText = () => { const m = sent.filter(isMsg).at(-1)?.p; return m?.text || m?.caption || m?.rich_message?.html || ''; };
const notes = [];
const expect = (cond, what) => { notes.push(`${cond ? 'OK   ' : 'WRONG'} ${what}`); html.push(`<div class="${cond ? 'ok' : 'wrong'}">${cond ? '✓' : '✗ WRONG:'} ${escH(what)}</div>`); console.log(`      ${cond ? 'OK   ' : 'WRONG'} ${what}`); };
const want = (name) => !only || only.split(',').includes(name);
const searchUntilOffers = async () => { for (let i = 0; i < 3 && trip().status === 'sent'; i++) await cron('cron: the search runs'); };

// =====================================================================================================
if (!want('start')) sqlite.prepare('INSERT INTO prefs (telegram_id, lang, updated_at) VALUES (?, ?, ?)').run(ME, 'uz', Date.now());
if (want('start')) {
  section('1. First contact');
  await say('/start');
  await tap('lg:uz', 'Oʻzbekcha');
  await say('salom');
  await say('sen nima qila olasan?');
}

if (want('trip')) {
  section('2. A trip: request, options from fares, choose, book');
  await say(`Istanbulga ${iso(20).slice(8)}-sanada uchishim kerak (${iso(20)}), ${iso(24)} da qaytaman. Bir oʻzim, ertalabki reys boʻlsin`);
  expect(trip()?.status === 'draft' && fields().date_from === iso(20) && fields().date_to === iso(24) && fields().travelers === 1, `request understood: Istanbul ${iso(20)} → ${iso(24)}, 1 person (${JSON.stringify(fields())})`);
  await tap(`ap:${trip().id}`, '✅ Tasdiqlash va qidirish');
  await searchUntilOffers();
  expect(trip().status === 'offers', 'options shown');
  const offers = JSON.parse(trip().offers);
  expect(offers.length >= 2 && new Set(offers.map((o) => o.outbound)).size === offers.length, `${offers.length} different flights`);
  const first = offers.map((o) => o.outbound).join(' | ');
  await tap(`ot:${trip().id}`, 'Boshqa variantlarni soʻrash');
  await searchUntilOffers();
  const second = JSON.parse(trip().offers).map((o) => o.outbound).join(' | ');
  expect(trip().status === 'offers' && second !== first, `"other options" shows other flights, not the same list (${second})`);
  await say('arzonrogʻi yoʻqmi?');
  await searchUntilOffers();
  expect(/arzon/i.test(lastText()), 'asked for cheaper: an honest answer about cheaper flights');
  const ch = lastButtons('ch:')[0];
  if (ch) await tap(ch, 'choose option 1');
  await tap(`bl:${trip().id}`, '🔗 Bron havolalari');
  await tap(`bk:${trip().id}`, '✅ Bron qildim');
  expect(trip().status === 'booked' && trip().flight_at, 'booked, flight time known');
  await say('safarim qanday holatda?');
  await say('✈️ Mening safarlarim');
  await tap(`tv:${trip().id}`, 'trip card');
  await tap(`tc:${trip().id}`, '📅 calendar file');
  const before = sent.length;
  offset += Math.max(0, trip().flight_at - 24 * 3600e3 - Date.now()) + 60e3; await cron('24 h before the flight');
  offset += Math.max(0, trip().flight_at - 3 * 3600e3 - Date.now()) + 60e3; await cron('3 h before the flight');
  expect(sent.slice(before).filter((x) => x.method === 'sendMessage').length >= 2, 'flight reminders sent (24 h and 3 h)');
  await say('uchib keldim, endi eslatmang');
  expect(trip().status === 'done', 'trip closed as done, not cancelled');
}

if (want('intake')) {
  section('3. Requests that need questions: a country, unknown place, flexible dates, nonsense');
  await say('Xitoyga uchmoqchiman');
  const dc = lastButtons('dc:')[0];
  expect(!!dc && lastButtons('dco:').length === 1, 'country: city buttons and "other city"');
  await say('nihao');
  expect(!fields().destination || fields().destination_kind === 'country', '"nihao" is not taken as a city');
  if (dc) await tap(dc, 'first city');
  await say(`${iso(30)} kuni, 2 kishi, bir tomonga`);
  expect(trip().status === 'draft' && fields().one_way && fields().travelers === 2, `one way, 2 people (${JSON.stringify(fields())})`);
  await tap(`cx:${trip().id}`, 'cancel');
  await say('Idinga bormoqchiman ertaga');
  expect(/topa olmadim|Idin/.test(lastText()), 'an unknown place is asked about, not accepted');
  await say('Guanchjouga kelasi oyning oʻrtalarida, qaysi kuni arzon boʻlsa, bir tomonga, 2 kishi');
  expect(trip().status === 'draft' && !fields().date_from && fields().date_flex, `flexible dates kept as a note, not invented (${JSON.stringify(fields())})`);
  await say('reyslar roʻyxatini ber');
  await searchUntilOffers();
  expect(trip().status === 'offers', 'flexible search gives options');
  await say('Dubayga 5-fevralda, 1 kishi, qaytish 9-fevral');
  expect(fields().destination && /dub/i.test(fields().destination_en || fields().destination), 'a new destination starts a new request');
  await tap(`cx:${trip().id}`, 'cancel');
}

if (want('secretary')) {
  section('4. Secretary: calendar, reminders, agenda');
  await say('🗂 Shaxsiy kotib');
  await say('ertaga soat 15:00 da Hilton mehmonxonasida investorlar bilan uchrashuv');
  await say('ertaga 15:30 da bank bilan qoʻngʻiroq');
  await say('juma kuni Bobur bilan uchrashuv bor');
  await say('soat 10 da, ofisda');
  await say('har kuni ertalab 8 da dori ichishni eslatib tur');
  await say('20 daqiqadan keyin onamga qoʻngʻiroq qilishni eslat');
  await say('har oyning 1-sanasida ijara toʻlovini eslat');
  await say('ertaga nima rejalarim bor?');
  await tap('ag:w', '📆 Hafta');
  await tap('rl', '⏰ Eslatmalar');
  await forward(21, '21 minutes later: the reminder is due');
  expect(/onam/i.test(lastText()), 'the 20-minute reminder arrived');
  const rs = lastButtons('rs:')[0];
  if (rs) await tap(rs, 'snooze');
  // next morning: the brief, then the meeting heads-up
  const toMorning = (24 - localNow().getUTCHours() + 8) * 60 - localNow().getUTCMinutes() + 1;
  await forward(toMorning, 'next morning 08:01: the brief and the daily reminder');
  await forward(6 * 60 + 30, '14:31: heads-up for the 15:00 meeting');
}

if (want('calendar')) {
  section('5. A photo of his year calendar');
  const img = asset('year2027.jpg');
  if (img) {
    await sendFile('photo', 'CAL2027', img, {}, '');
    const ci = lastButtons('ci:')[0];
    expect(!!ci, 'the marked days are listed with an add button');
    expect(/Yaponiya/.test(lastText()) && /Germaniya/.test(lastText()) && /Dubay/.test(lastText()) && /Kengash/.test(lastText()), 'Japan, Germany, Dubai and the board meeting are all read');
    if (ci) { await tap(ci, '✅ Qoʻshish'); await tap(ci, '✅ Qoʻshish (second tap)'); }
    await tap('ag:y', '🗓 Yil');
    await say('iyun oyida nima rejalarim bor?');
    await tap('cl', '📲 Telefon kalendariga ulash');
    const link = (lastText().match(/https:\/\/bot\.example(\/cal\/[^\s<"]+\.ics)/) || [])[1];
    if (link) {
      const ics = await (await worker.fetch(new Request('https://bot.example' + link), env, ctx)).text();
      fs.writeFileSync(`${outDir}/feed.ics`, ics);
      expect(/DTSTART;VALUE=DATE:20270810\r\nDTEND;VALUE=DATE:20270816/.test(ics), 'phone calendar feed: Germany is one event, 10–15 August');
    } else expect(false, 'calendar link found');
  }
  await say('kalendarimga kiritib qoʻy: 3-mart direktorlar kengashi soat 11:00, 12–18-may Dubay safari, 1-sentabr koʻrgazma');
  const ci2 = lastButtons('ci:')[0];
  if (ci2) await tap(ci2, '✅ Qoʻshish');
}

if (want('files')) {
  section('6. Any format: Word, Excel, PowerPoint, PDF, voice, things it cannot read');
  for (const [name, mime] of [['plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['plan.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['plan.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']]) {
    const b = asset(name);
    if (!b) continue;
    await sendFile('document', name, b, { file_name: name, mime_type: mime }, name === 'plan.pptx' ? 'bu faylda nima yozilgan, qisqacha ayt' : 'shu rejadagi sanalarni kalendarimga kiritib qoʻy');
    const cj = lastButtons('cj:')[0];
    if (cj) await tap(cj, '❌ Kerak emas');
  }
  await sendFile('document', 'PDF1', tinyPdf(['Hurmatli Azizbek Karimovich!', '', "Sizni 2027-yil 20-yanvar kuni soat 10:00 da bo'ladigan", "investitsiya forumiga taklif qilamiz. Forum Toshkent shahrida o'tadi.", '', "Hurmat bilan, tashkiliy qo'mita"]), { file_name: 'taklifnoma.pdf', mime_type: 'application/pdf' }, 'ingliz tiliga tarjima qil');
  const v = asset('voice.ogg');
  if (v) await sendFile('voice', 'VOICE1', v, { mime_type: 'audio/ogg', duration: 5 });
  await sendFile('document', 'ZIP1', new Uint8Array([80, 75, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), { file_name: 'hujjatlar.zip', mime_type: 'application/zip' }, 'mana hujjatlar');
  await sendFile('document', 'DOC1', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]), { file_name: 'eski.doc', mime_type: 'application/msword' });
  await sendFile('sticker', 'STK1', new Uint8Array([1, 2, 3, 4]), { is_animated: false, is_video: false, emoji: '👍' });
  await step('» [location]', { message: { message_id: ++msgId, ...from(owner), location: { latitude: 41.31, longitude: 69.28 } } }, '<i>📍 location</i>');
  for (let i = 0; i < 3; i++) await cron('cron: files are saved'); // a run saves a few files at a time
  const saved = sqlite.prepare('SELECT kind, file_name, size, saved FROM inbox WHERE file_id IS NOT NULL ORDER BY id').all();
  expect(saved.length > 0 && saved.every((r) => r.saved === 1), `every file sent is saved: ${saved.map((r) => `${r.kind}${r.file_name ? ' ' + r.file_name : ''} ${r.size}B`).join(', ')}`);
}

if (want('ticket')) {
  section('7. A ticket for a trip the bot does not know');
  const d = iso(40), b = iso(45);
  await sendFile('document', 'TICKET1', tinyPdf(['ELECTRONIC TICKET / E-BILET', 'Passenger: TESTOV AZIZBEK MR', 'Booking reference: QX7K2P', '', `Flight HY 601  Tashkent (TAS) - Frankfurt (FRA)`, `Date ${d}  Departure 07:25  Arrival 11:10`, '', `Flight HY 602  Frankfurt (FRA) - Tashkent (TAS)`, `Date ${b}  Departure 13:40  Arrival 22:55`, '', 'Baggage: 1PC 23 kg', 'Fare: 780 USD']), { file_name: 'eticket.pdf', mime_type: 'application/pdf' }, 'mana chiptam');
  expect(trip().status === 'booked' && fields().date_from === d, `a booked trip is created from the ticket (${trip().status}, ${JSON.stringify(fields()).slice(0, 200)})`);
  await tap(`tv:${trip().id}`, 'trip card');
}

if (want('change')) {
  section('5b. Cancelling and moving calendar events by message');
  sqlite.prepare('DELETE FROM cal_events WHERE owner_id = ?').run(ME); // this part starts from an empty calendar
  const evs = () => sqlite.prepare('SELECT * FROM cal_events WHERE owner_id = ? ORDER BY start_at').all(ME);
  const hm = (ms) => new Date(ms + 5 * 3600e3).toISOString().slice(11, 16);
  const md = (ms) => new Date(ms + 5 * 3600e3).toISOString().slice(5, 10);
  const find = (re) => evs().find((e) => re.test(e.title));
  await say('ertaga soat 15:00 da Hilton mehmonxonasida investorlar bilan uchrashuv');
  await say('indinga soat 11 da bank bilan qoʻngʻiroq');
  await say('kalendarimga kiritib qoʻy: iyunda 5-10 Yaponiya, avgustda 10-15 Germaniya, 14-oktabr kengash');
  const ci = lastButtons('ci:')[0];
  if (ci) await tap(ci, '✅ Qoʻshish');
  const n0 = evs().length;
  expect(n0 === 5, `five events to work with (${n0})`);
  await say('ertangi uchrashuvni soat 16 ga koʻchir');
  expect(hm(find(/investor/i)?.start_at ?? 0) === '16:00', 'the meeting is now at 16:00');
  await say('перенеси звонок с банком на 12:30');
  expect(hm(find(/bank/i)?.start_at ?? 0) === '12:30', 'the call is now at 12:30 (asked in Russian)');
  await say('Germaniyani 12-18 avgustga suring');
  { const g = find(/german/i); expect(g && md(g.start_at) === '08-12' && md(g.end_at) === '08-18', `Germany is now 12–18 August (${g && md(g.start_at)} – ${g && md(g.end_at)})`); }
  await say('14-oktabrdagi kengashni kalendardan oʻchirib tashla');
  expect(evs().length === n0, 'nothing is deleted before he confirms');
  const xd = lastButtons('xd:')[0];
  if (xd) await tap(xd, '🗑 Oʻchirish');
  expect(evs().length === n0 - 1 && !find(/kengash/i), 'the council is deleted after the tap');
  await say('Yaponiyani kalendardan olib tashla');
  await tap('xn', 'Yoʻq, qolsin');
  expect(!!find(/yapon/i), '"leave it" keeps Japan');
  await say('Dilshod bilan tushlikni bekor qil');
  expect(evs().length === n0 - 1, 'an event that does not exist: nothing deleted');
  await say('bank bilan qoʻngʻiroqni koʻchir');
  await say('kelasi dushanba soat 9 ga');
  { const b = find(/bank/i); expect(b && hm(b.start_at) === '09:00' && new Date(b.start_at + 5 * 3600e3).getUTCDay() === 1, 'asked when, then moved to Monday 09:00'); }
  await say('investorlar bilan uchrashuv 16 da emas, 17:30 da boʻladi');
  expect(hm(find(/investor/i)?.start_at ?? 0) === '17:30', 'a correction moves the meeting to 17:30');
  await say('investorlar bilan uchrashuv Hiltonda emas, Hyatt mehmonxonasida boʻladi');
  { const v = find(/investor/i); expect(v && /hyatt/i.test(v.location || '') && hm(v.start_at) === '17:30', `only the place changes (${v?.location}, ${v && hm(v.start_at)})`); }
  // Two events that fit the same words: the bot asks which one, and the tap carries the whole change.
  await say('juma kuni soat 14 da bank bilan qoʻngʻiroq');
  const banks = () => evs().filter((e) => /bank/i.test(e.title));
  expect(banks().length === 2, 'a second call with the bank is added, not taken as a move');
  await say('bank bilan qoʻngʻiroqni soat 10:15 ga koʻchir');
  const xm = lastButtons('xm:');
  expect(xm.length === 2 && banks().every((e) => hm(e.start_at) !== '10:15'), 'two calls fit: asks which one, changes nothing yet');
  if (xm[0]) await tap(xm[0], 'the first of the two');
  expect(banks().filter((e) => hm(e.start_at) === '10:15').length === 1, 'only the one he tapped is moved');
  await say('dori eslatmasini oʻchir');
  await tap('ag:y', '🗓 Yil');
}

if (want('edits')) {
  section('5c. An edited message and a reaction');
  const before = sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c;
  await say('ertaga soat 9 da tish shifokori');
  const mid = msgId - 1; // his message (the bot's reply took the next id)
  await step('» (edits that message: "ertaga soat 10 da tish shifokori")', { edited_message: { message_id: mid, ...from(owner), edit_date: 1, text: 'ertaga soat 10 da tish shifokori' } }, '<i>✏️ edited:</i> ertaga soat 10 da tish shifokori');
  expect(sqlite.prepare('SELECT COUNT(*) c FROM cal_events').get().c === before + 1 && /tahrirlaganingizni/.test(lastText()), 'the edit is not added as a second event; he is told to send it again');
  await step('» (puts 👍 on a message)', { message_reaction: { chat: { id: ME, type: 'private' }, message_id: mid, user: owner, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '👍' }] } }, '<i>👍 reaction</i>');
  const kinds = sqlite.prepare(`SELECT kind, text FROM inbox WHERE kind IN ('edit', 'reaction') ORDER BY id`).all();
  expect(kinds.length === 2 && kinds[0].text.includes('soat 10') && kinds[1].text === '👍', `both are kept (${kinds.map((k) => k.kind + ': ' + k.text).join(' | ')})`);
  await say('tish shifokorini soat 10 ga koʻchir');
  expect(new Date((sqlite.prepare(`SELECT start_at FROM cal_events ORDER BY id DESC`).get()?.start_at ?? 0) + 5 * 3600e3).toISOString().slice(11, 16) === '10:00', 'said as a new message, the change is made');
}

if (want('words')) {
  section('8. Translation, letters, questions, off-topic');
  await say('bu matnni rus tiliga tarjima qil: Hurmatli hamkorlar, uchrashuvni dushanba kuniga koʻchirishni taklif qilamiz.');
  await say('Germaniya elchixonasiga viza arizamni tezroq koʻrib chiqishni soʻrab rasmiy xat yoz');
  const lr = lastButtons('lr:')[0];
  if (lr) { await tap(lr, '✏️ Oʻzgartirish'); await say('qisqaroq qil va ingliz tilida yoz'); }
  await say('Germaniyaga viza kerakmi?');
  await say('Tokioda hozir soat nechchi?');
  await say('menga palov retseptini yoz');
  await say('asdfgh qwerty');
  await say('14-oktabrdagi kengashni kalendardan oʻchirib tashla');
  await say('ertangi uchrashuvni soat 16 ga koʻchir');
  await say('rahmat!');
  await say('/help');
  await say('/passport AZIZBEK TESTOV, FA0000000, 2031-05-01 gacha');
  expect(sqlite.prepare(`SELECT COUNT(*) c FROM inbox WHERE raw LIKE '%FA0000000%'`).get().c === 0 && sqlite.prepare(`SELECT COUNT(*) c FROM chat_log WHERE text LIKE '%FA0000000%'`).get().c === 0, 'the passport text is in neither the archive nor the chat log');
}

if (want('ru')) {
  section('9. Russian');
  await say('/ru');
  await say('Напомни завтра в 9 утра позвонить в посольство');
  await say('Что у меня на этой неделе?');
  await say(`Мне нужно в Стамбул ${iso(25)}, обратно ${iso(28)}, двое`);
  if (trip().status === 'draft') { await tap(`ap:${trip().id}`, '✅ Подтвердить'); await searchUntilOffers(); }
  await say('Переведи на узбекский: Встреча переносится на пятницу, 11:00.');
  await say('🗂 Личный секретарь');
  await tap('ag:y', '🗓 Год');
  await say('/uz');
}

if (want('people')) {
  section('10. Other people: a stranger, access, the maintainer\'s commands');
  const stranger = { id: 555001, is_bot: false, first_name: 'Sardor', username: 'sardor_test' };
  await say('Salom, menga ham kerak', stranger);
  const ma = lastButtons('ma:')[0];
  if (ma) await tap(ma, '✅ Give access');
  await say('/users');
  await say('/inbox 12');
  await say('/files');
  const f = (lastText().match(/\/file_\d+/) || [])[0];
  if (f) await say(f);
  await say('/chat');
  await say('/health');
  await say('/alltrips');
  await say('/log 8');
}

// ---------- write the transcript ----------
const css = `body{font:14px/1.38 -apple-system,Segoe UI,Roboto,sans-serif;background:#8ba6bf;margin:0;padding:10px;width:400px}
h2{font-size:15px;background:#1f3a55;color:#fff;padding:6px 10px;border-radius:8px;margin:18px 0 8px}
.me{background:#e1ffc7;margin:6px 0 6px 70px;padding:7px 10px;border-radius:12px 12px 2px 12px;white-space:pre-wrap;word-wrap:break-word}
.rich h2{font-size:19px;margin:2px 0 6px}.rich h3{font-size:17px;margin:2px 0 6px}.rich h4{font-size:15px;margin:10px 0 4px}.rich p{margin:5px 0}.rich table{width:100%;border-collapse:collapse;margin:4px 0;font-size:13.5px}.rich td{padding:4px 2px;border-bottom:1px solid #e6ebf0;vertical-align:top}.rich ul{margin:4px 0;padding-left:20px}.rich footer{color:#8a96a3;font-size:12px;margin-top:6px}.rich mark{background:#dbeafe;border-radius:4px;padding:0 4px}.rich .row{display:flex;gap:6px;margin:6px 0}.rich .btn.in{flex:1;text-align:center}.rich details{margin:6px 0}.rich summary{cursor:pointer}
.pic{display:block;width:calc(100% + 20px);margin:-7px -10px 6px;border-radius:12px 12px 0 0}
.bot{background:#fff;margin:6px 40px 6px 0;padding:7px 10px;border-radius:12px 12px 12px 2px;word-wrap:break-word}
.sys{text-align:center;color:#fff;font-size:12px;margin:8px 0;background:#5b7893;border-radius:10px;padding:2px 8px}
.kb{margin-top:6px}.row{display:flex;gap:4px;margin-top:4px}.btn{flex:1;text-align:center;background:#dbe7f2;border-radius:6px;padding:6px 4px;font-size:13px;color:#1f5b93}
.btn.url{background:#e8f0d8}.btn.success{background:#31b545;color:#fff}.btn.danger{background:#e53935;color:#fff}.btn.primary{background:#3390ec;color:#fff}
blockquote{margin:4px 0;padding:5px 9px 5px 10px;border-left:3px solid #3390ec;background:#e9f2fb;border-radius:5px}.kbds{margin-top:6px}.kbd{display:inline-block;background:#eee;border-radius:6px;padding:4px 8px;margin:2px;font-size:12px}
.meta{font-size:10px;color:#9aa;text-align:right;margin-top:3px}.bad,.wrong{background:#ffd7d7;color:#900;padding:4px 8px;border-radius:6px;margin:4px 0;font-weight:600}
.ok{background:#d9f5dd;color:#064;padding:3px 8px;border-radius:6px;margin:4px 0;font-size:12px}.to{font-size:10px;color:#a60}.tap{color:#1f5b93}
a{color:#1f6fb5}pre,code{font:12px ui-monospace,monospace;white-space:pre-wrap;word-break:break-all}`;
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(`${outDir}/transcript${only ? '-' + only.replace(/,/g, '-') : ''}.html`, `<!doctype html><meta charset="utf-8"><style>${css}</style>${html.join('\n')}`);
const slow = steps.filter((s) => s.ms > 25000);
console.log(`\nSteps ${steps.length}; Gemini calls ${geminiCalls}; slowest ${(Math.max(...steps.map((s) => s.ms)) / 1000).toFixed(1)} s (${steps.slice().sort((a, b) => b.ms - a.ms)[0].label.slice(0, 60)}); over 25 s: ${slow.length ? slow.map((s) => s.label.slice(0, 40)).join(' | ') : 'none'}`);
console.log(`Real Telegram: ${REAL_TG ? `${realStats.sent} accepted, ${realStats.failed} refused, ${realStats.entities} formatting entities` : 'off (rules only)'}`);
console.log(`Problems: ${tgErrors.length ? '\n  ' + tgErrors.join('\n  ') : 'none'}`);
console.log(`Errors reported to the maintainer: ${sent.filter((x) => /Bot (error|warning)/.test(x.p.text || '')).map((x) => x.p.text.replace(/\s+/g, ' ').slice(0, 300)).join('\n  ') || 'none'}`);
console.log(`Checks: ${notes.filter((n) => n.startsWith('OK')).length} ok, ${notes.filter((n) => n.startsWith('WRONG')).length} wrong${notes.filter((n) => n.startsWith('WRONG')).map((n) => '\n  ' + n).join('')}`);
await sleep(1500); // let the last deletes finish
process.exit(0);
