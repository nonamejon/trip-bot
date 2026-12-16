// One Gemini call per step. Handles text plus voice notes, PDFs and photos in the same request.

import { localISODate } from './util.js';

// How Gemini should write for the owner's language.
const STYLE = {
  uz: {
    name: 'Uzbek (Latin script, with oʻ and gʻ)', polite: 'addressing him politely with "siz"', origin: 'Toshkent',
    places: 'the usual Uzbek spelling of place names (Toshkent, Istanbul, Dubay, Moskva)',
    labels: '"1-variant", "2-variant", ...', ret: '"15-noyabr 19:30"', stops: '"toʻgʻri reys" or "X orqali 1 ta qoʻnish"',
  },
  ru: {
    name: 'Russian', polite: 'addressing him politely with "вы"', origin: 'Ташкент',
    places: 'the usual Russian spelling of place names (Ташкент, Стамбул, Дубай, Москва)',
    labels: '"Вариант 1", "Вариант 2", ...', ret: '"15 ноября 19:30"', stops: '"прямой" or "1 пересадка в X"',
  },
};
const style = (lang) => STYLE[lang] || STYLE.uz;

// thinking: 'low' for quick routing steps (Gemini 3 thinking level); omitted = model default.
// timeoutMs: how long one call may take. Writing tasks (letters, offers) can take 10-25 s on Gemini.
// tools: e.g. [{ google_search: {} }] to let Gemini search the web (then no schema; it returns text).
// thinkingBudget: a cap on thinking tokens instead of a level (a level alone sometimes runs to 6,000 tokens and 40 s).
// Every field that may be null (and every list, which may be empty) must be written out. Left optional, gemini-4-hydrogen
// skips fields the message does give: the time of a meeting, "daily", the target language (eval 2026-12-16: 6 of 80 wrong).
// Nothing is forced to be invented: null and [] stay valid answers.
export function strict(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = { ...schema };
  if (out.items) out.items = strict(out.items);
  if (out.properties) {
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, strict(v)]));
    const must = Object.entries(out.properties).filter(([, v]) => v.nullable || v.type === 'ARRAY').map(([k]) => k);
    out.required = [...new Set([...(out.required || []), ...must])];
  }
  return out;
}

export async function gemini(env, { prompt, media = [], schema = null, temperature = 0.2, thinking = null, thinkingBudget = null, timeoutMs = 25000, tools = null }) {
  const parts = [{ text: prompt }, ...media.map((m) => ({ inline_data: { mime_type: m.mime, data: m.b64 } }))];
  const generationConfig = { temperature };
  if (schema) { generationConfig.responseMimeType = 'application/json'; generationConfig.responseSchema = strict(schema); }
  if (thinkingBudget != null) generationConfig.thinkingConfig = { thinkingBudget };
  else if (thinking) generationConfig.thinkingConfig = { thinkingLevel: thinking };
  const body = JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig, ...(tools ? { tools } : {}) });
  const r = await callGemini(env, body, timeoutMs);
  const j = await r.json();
  // Thought parts (thinking models) are not the answer.
  const text = (j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
  const why = j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || '?';
  if (!text) throw new Error(`Gemini returned no text (${why}): ` + JSON.stringify(j).slice(0, 300));
  if (!schema) return text;
  try { return JSON.parse(text); }
  catch { throw new Error(`Gemini returned invalid JSON (${why}): ` + text.slice(0, 300)); }
}

// Gemini sometimes answers "busy" (429/5xx) at once, or is slow. A quick "busy" is retried once, after a short pause;
// a slow call is not retried (a second slow call would only add delay). Always model GEMINI_MODEL.
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
async function callGemini(env, body, timeoutMs) {
  const model = env.GEMINI_MODEL || 'gemini-4-hydrogen';
  const started = Date.now();
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    const left = timeoutMs - (Date.now() - started);
    if (left < 3000) break;
    let r;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body,
        signal: AbortSignal.timeout(left),
      });
    } catch (e) {
      throw new Error(`Gemini ${model} ${e.name === 'TimeoutError' ? `timed out after ${Math.round((Date.now() - started) / 1000)} s` : 'failed: ' + e.message}`);
    }
    if (r.ok) return r;
    last = new Error(`Gemini ${model} HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    if (!RETRYABLE.has(r.status)) break;
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw last;
}

const S = (nullable = true) => ({ type: 'STRING', nullable });

// ---------- 1. Owner message (text and/or voice/photo/PDF) -> request fields ----------
const REQUEST_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transcript: S(), origin: S(), destination: S(), date_from: S(), date_to: S(),
    travelers: { type: 'INTEGER', nullable: true }, traveler_names: S(), flight_pref: S(),
    one_way: { type: 'BOOLEAN', nullable: true }, date_flex: S(), window_from: S(), window_to: S(),
    origin_iata: S(), destination_iata: S(),
    destination_kind: { type: 'STRING', enum: ['city', 'country'], nullable: true }, destination_unknown: { type: 'BOOLEAN', nullable: true },
    city_options: { type: 'ARRAY', nullable: true, items: { type: 'OBJECT', properties: { name: { type: 'STRING' }, iata: { type: 'STRING' } }, required: ['name', 'iata'] } },
    wants_search: { type: 'BOOLEAN', nullable: true },
    baggage: S(), hotel: S(), budget: S(), notes: S(),
  },
};

// history: the recent conversation (util.recentChat), so earlier answers and the bot's questions are known.
export function parseRequest(env, draft, text, media, lang = 'uz', history = '') {
  const S = style(lang);
  const prompt = `You are the parsing step of a Telegram travel assistant for a senior executive based in Tashkent. ${nowLine(env)}
He writes or speaks in Uzbek, Russian or English, sometimes mixed.${media.length ? ' His message includes the attached file (a voice note, photo or document); read or transcribe it.' : ''}

Recent conversation with the bot, oldest first (the bot's lines show what it already understood and what it asked):
"""${history || '(none)'}"""

The trip request so far (JSON, may be empty): ${JSON.stringify(draft)}
His new message: """${text || '(none, see attachment)'}"""

Return the complete, updated trip request as JSON:
- destination: the city (add the country only if unclear).
- origin: where he flies from; "${S.origin}" unless he says otherwise.
- date_from, date_to: only exact dates he gave; ALWAYS digits "YYYY-MM-DD", even though other values are in ${S.name}. "12-15 noyabr" / "с 12 по 15 ноября" means date_from = the 12th and date_to = the 15th. A length ("3 kunga", "на неделю") counts from date_from. Use the nearest future date.
- date_flex: if his dates are approximate or he wants the cheapest day ("oyning oʻrtalarida", "arzonroq kuni", "в конце месяца", "±2 kun"), describe it briefly, including the return if it is flexible too (e.g. "noyabr oʻrtalari, borib-kelish eng arzon kunlarda"), and leave date_from/date_to null unless he gave exact dates. Never turn an approximate date into an exact one. Else null.
- window_from, window_to: when date_flex is set, the earliest departure and latest return dates of that window, "YYYY-MM-DD" ("noyabr oʻrtalari" = about the 10th to the 20th); else null.
- origin_iata, destination_iata: the 3-letter IATA city code of the origin and destination (TAS, IST, DXB, CAN, MOW...); null if no destination yet or it is a country.
- destination_kind: "country" if he named only a country or a big region ("Xitoy", "Turkiya", "Yevropa", "Китай") and no city; "city" otherwise.
- destination_unknown: true only if the destination he named is not a real place you recognise (a typo you cannot resolve, a made-up word, like "Idin"); then copy it as he wrote it into destination and leave destination_iata null. If it is a misspelling of a real place ("Guanjov" = Guangzhou), use the real place and false. Else null.
- city_options: only when destination_kind is "country" (or a region of one): the 4 cities there with an airport that people from Tashkent most often fly to, most popular first, each { name (in ${S.name}), iata (3-letter IATA city code) }; else null. He may also name any other city.
- wants_search: true if in this message he asks to search now or see the flights ("reyslar roʻyxatini ber", "qidir", "variantlarni koʻrsat", "shunday yubor", "найди билеты"); else null.
- one_way: true if he wants a one-way ticket ("bir tomonga", "в одну сторону", "qaytish kerak emas"); then date_to is null. Otherwise null.
- travelers: the number of people travelling, ONLY if he says it ("yolgʻiz", "bir kishilik", "1 kishi", "вдвоём", "3 kishi"). Numbers in dates, times, prices or lengths of stay are never the traveler count. null if he has not said.
- baggage: ONLY what he says ("faqat qoʻl yuki", "1 chamadon", "23 kg"); null if he has not said. Never assume a default and never ask for it.
- traveler_names, flight_pref (time of day, direct or not, class), hotel (his wishes, short), budget, notes: only what he says.
- transcript: if there is a voice note, its transcript in the original language; else null.
Keep earlier values unless he changes or corrects them; a correction always wins. If he complains that a value is wrong, fix that value. Never invent anything. Text values in ${S.name}, using ${S.places}.`;
  return gemini(env, { prompt, media, schema: REQUEST_SCHEMA, thinking: 'low', timeoutMs: 30000 });
}

// ---------- 2. Agent message(s) -> structured options ----------
const OFFERS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    offers: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          label: { type: 'STRING' }, airline: S(), outbound: S(), outbound_datetime: S(), return: S(), stops: S(), baggage: S(),
          date_out: S(), date_back: S(), flight_link: S(), hotel_link: S(), return_datetime: S(), out_tz: S(), return_tz: S(),
          flight_price: { type: 'NUMBER', nullable: true }, hotel_price_night: { type: 'NUMBER', nullable: true },
          hotel: S(), distance: S(), total_price: { type: 'NUMBER', nullable: true }, currency: S(),
          refund: { type: 'STRING', enum: ['full', 'penalty', 'none', 'unknown'] }, refund_note: S(),
        },
        required: ['label', 'refund'],
      },
    },
    recommended: { type: 'INTEGER', nullable: true },
    reason: S(), note: S(),
    origin_en: S(), destination_en: S(), area_en: S(), origin_iata: S(), destination_iata: S(),
  },
  required: ['offers'],
};

export function parseOffers(env, fields, agentTexts, media, lang = 'uz') {
  const S = style(lang);
  const prompt = `You are the parsing step of a Telegram travel assistant. A travel agent is answering this request:
${JSON.stringify(fields)}

Everything the agent has written for this request so far (later messages may add details to earlier options):
"""${agentTexts.join('\n\n---\n\n') || '(see attachment)'}"""
${media.length ? 'The agent also attached the file(s) included here; read them.' : ''}

Return JSON:
offers: every option the agent gave, in order, each with label (${S.labels}), airline, outbound (short, like "07:40 → 10:55"), outbound_datetime ("YYYY-MM-DDTHH:MM", local departure time), return_datetime (the same for the return flight's departure; null if one-way or not stated), out_tz and return_tz (IANA time zone of the departure airport of the outbound and of the return flight, like "Asia/Tashkent", "Europe/Istanbul"; null if unknown), return (short, with date and time, like ${S.ret}), stops (${S.stops}), baggage (the fare's allowance, short, like "23 kg" or "hand luggage only"), hotel (name and stars), distance (to where he needs to be), total_price (number, everything together), flight_price (the flights alone, if given), hotel_price_night (the hotel per night, if given), currency (ISO code, like "USD"), refund ("full", "penalty", "none" or "unknown"), refund_note, date_out and date_back ("YYYY-MM-DD" of the outbound and return flights; date_back null if one-way), flight_link and hotel_link (http(s) URLs given in the text for booking that flight and that hotel; null if none).
origin_iata, destination_iata: 3-letter IATA city codes of the cities the flights go between; origin_en, destination_en: the origin and destination cities in English; area_en: the area where he wants to stay, in English (e.g. "Levent, Istanbul"), or the destination city.
recommended: index (0-based) of the best fit for the request: his wishes on flight time and hotel location first, then flexibility, then price.
reason: one short sentence saying why.
note: the agent's remark about the options as a whole (a "Note:" line: only one airline flies this route that day, a nearby day is cheaper, what was adapted), in one or two short sentences, keeping any alternatives it names (other hotels, other days) with their prices; else null.
Write all free-text values in ${S.name}; keep airline names, flight numbers and hotel names as they are.
Use only what the agent wrote; anything not stated stays null or "unknown". If there are no options in the text, return offers: [].`;
  return gemini(env, { prompt, media, schema: OFFERS_SCHEMA, timeoutMs: 40000 });
}

// ---------- 3. Short transcription for voice notes sent mid-trip ----------
export async function transcribe(env, media) {
  const r = await gemini(env, {
    prompt: 'Transcribe this voice note in its original language. Return JSON {"transcript": string}.',
    media, schema: { type: 'OBJECT', properties: { transcript: { type: 'STRING' } }, required: ['transcript'] },
  });
  return r.transcript || '';
}

// ======================= personal secretary =======================

const LANG_NAME = { uz: 'Uzbek (Latin script, with oʻ and gʻ)', ru: 'Russian', en: 'English' };
const nowLine = (env) => {
  const d = new Date(Date.now() + (Number(env.TZ_OFFSET_MIN) || 0) * 60e3);
  const wd = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()];
  return `Now in Tashkent: ${wd} ${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}.`;
};

// ---------- 4. What is this message for? ----------
const ROUTE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    intent: { type: 'STRING', enum: ['trip', 'trip_note', 'trip_docs', 'trip_status', 'trip_cancel', 'trip_finish', 'event', 'event_change', 'events_many', 'reminder', 'translate', 'letter', 'agenda', 'reminders_list', 'chat', 'off_topic'] },
    transcript: S(),
    question: S(),
    reply: S(),
    ev_title: S(), ev_date: S(), ev_end_date: S(), ev_time: S(), ev_end_time: S(), ev_location: S(), ev_notes: S(),
    ev_remind_min: { type: 'INTEGER', nullable: true },
    ec_action: { type: 'STRING', enum: ['delete', 'move'], nullable: true },
    ec_ids: { type: 'ARRAY', items: { type: 'INTEGER' }, nullable: true },
    ec_date: S(),
    rm_text: S(), rm_date: S(), rm_time: S(),
    rm_repeat: { type: 'STRING', enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly'], nullable: true },
    tr_text: S(), tr_target: S(),
    lt_request: S(),
    ag_from: S(), ag_to: S(),
  },
  required: ['intent'],
};

// ctx: { lang, trip: { code, status, destination } | null, pending: earlier unfinished message or null, history: recent chat,
//        events: his coming calendar events, one per line "#id date time title" (so he can cancel or move one by name) }
export function routeMessage(env, text, media, ctx) {
  const L = LANG_NAME[ctx.lang] || LANG_NAME.uz;
  const hist = ctx.history ? `Recent conversation with the bot, oldest first:\n"""${ctx.history}"""\n` : '';
  const trip = ctx.trip ? `His current trip: ${ctx.trip.code} to ${ctx.trip.destination || '(destination not given yet)'}, status "${ctx.trip.status}" (collecting = the bot is still asking him for trip details; draft = waiting for his approval; sent/offers/chosen/booked = the travel agent is working on it).` : 'He has no trip in progress.';
  const cal = ctx.events ? `His calendar, coming events ("#id date time title"):\n"""${ctx.events}"""\n` : 'His calendar has no coming events.\n';
  const prompt = `You route messages for a Telegram assistant of a senior executive${ctx.name ? ` named ${ctx.name}` : ''}, based in Tashkent. It is his travel assistant and personal secretary.
${nowLine(env)}
He writes or speaks in Uzbek, Russian or English, sometimes mixed.${media.length ? ' His message includes the attached file (voice note, photo or document); listen to it or read it.' : ''}
${trip}
${cal}${hist}
${ctx.pending ? `His previous message was not complete and you asked him a question about it: """${ctx.pending}""". If this message answers it, combine both.` : ''}

His message: """${text || '(none, see attachment)'}"""

Decide the intent:
- trip: a new trip or flight/hotel request, or more details/changes for the trip being collected or the draft ("2 kishi", "13-noyabrdan", "add Bobur"). Also whenever he names a destination or travel dates that differ from his current trip, even a nearby city or the same country ("Xitoyga 20 kuni uchishim kerak" while the trip is to Urumchi on the 18th): that is a new request.
- trip_note: only when his current trip is already being searched or booked (status sent, offers, chosen or booked): a wish or question about its options or booking, without a new destination or new dates (cheaper, a direct flight, an earlier time, another hotel, seat, meal, "agentga ayt ..."). While the trip is collecting or draft, anything about it, including complaints about the card ("why 13 passengers?"), is trip.
- trip_docs: he sends his ticket, booking confirmation, boarding pass or hotel voucher (a file or photo) for his trip.
- trip_status: he asks where his trip/booking stands.
- trip_cancel: he wants to cancel a trip that has not happened yet ("bekor qil", "отмени поездку").
- trip_finish: the trip has already happened or is under way and he wants no more reminders about it ("allaqachon uchib keldim", "bordim, endi eslatma", "я уже прилетел", "stop reminding me"). Never trip_cancel for this.
- event: put a new meeting/appointment/event into his calendar ("ertaga 15:00 da uchrashuv", "встреча в пятницу в 10").
- event_change: cancel/delete or move/reschedule a meeting or event that is already in his calendar ("ertangi uchrashuvni bekor qil", "14-oktabrdagi kengashni kalendardan oʻchir", "uchrashuvni soat 16 ga koʻchir", "перенеси встречу на пятницу", "удали совещание"). Only when this message itself says so: a word for cancel, delete, remove, move, postpone, reschedule or change, or a correction ("16 da emas, 17:30 da", "не в 10, а в 11"). A meeting he simply states with its day and time ("встреча с инвесторами в пятницу в 10", "juma kuni soat 14 da bank bilan qoʻngʻiroq") is a new event, even if one with the same name is already in his calendar and even if he has just been moving it in the earlier messages. A trip or flight: trip_cancel. A reminder: reminders_list.
- events_many: several dates or events for his calendar at once: a photo, screenshot or file of a calendar with marked, circled or highlighted days, a schedule, timetable or plan, or a message listing several dates or meetings. Only one event: event. A calendar picture with no marked days and no request: chat.
- reminder: remind him to do something at a time ("eslat", "напомни", "remind me"), once or repeating.
- translate: translate text, a voice note, a photo or a document.
- letter: write/draft a letter, email, official request, message or note for him.
- agenda: he asks what is planned (today, tomorrow, this week, a date, this month, the whole year or "full calendar": then ag_to one year from today).
- reminders_list: he asks to see his reminders, or to delete, stop or change one (the list has a delete button for each).
- chat: greetings, thanks, questions about what the bot can do, and questions that help with his trips or his work as an executive: visas and entry rules, weather or time zone at a destination, currency, what to pack, airports, local customs, business etiquette, how to word something. Put a short answer in reply.
- off_topic: anything unrelated to travel or his work: recipes, jokes, stories, homework, trivia, coding, health or legal advice, general chit-chat questions. Leave reply null (the bot answers with a fixed text).

Fill only the fields for the chosen intent:
transcript: if there is a voice note or round video, its transcript in the original language; else null.
event: ev_title (short, in his language), ev_date "YYYY-MM-DD", ev_time "HH:MM" or null for all-day, ev_end_time, ev_location, ev_notes, ev_remind_min (minutes before to remind him, only if he says so).
event_change: ec_action "delete" or "move"; ec_ids = the ids (the number after #) of the events in his calendar list above that he means: one when it is clear, several when more than one fits, empty when none fits (never guess); ec_date = the current date of the event he means "YYYY-MM-DD", if he says it; for a move, ev_date and ev_time = the NEW date and the NEW time (null for the part that stays the same); ev_end_date = the NEW last day of a several-day entry, ev_end_time = the NEW end time and ev_location = the NEW place, only if he says them (a change of place only is also "move").
reminder: rm_text (what to remind, short, in his language, as an instruction to him), rm_date "YYYY-MM-DD", rm_time "HH:MM", rm_repeat (none, daily, weekdays, weekly, monthly). "in 2 hours"/"через 20 минут" means from now. A date without a time means 09:00.
translate: tr_text = the text to translate (null if it is the attachment), tr_target = ISO code of the language he wants (uz, ru, en, tr, ...) or null if he did not say.
letter: lt_request = everything he said about the letter (recipient, purpose, details, tone, language).
agenda: ag_from and ag_to "YYYY-MM-DD" (today if he does not say).
Resolve relative dates and times from now, in Tashkent time.
question: if an event or reminder has no date or time you can work out, or a move says neither a new date or time nor a new place, one short question in ${L} asking only for that; else null.
reply: for chat only, a short answer in ${L}: at most 3 sentences, no lists. Tone: he is a very senior executive; always warm, respectful and courteous, ${ctx.lang === 'ru' ? 'addressing him with "вы"' : 'addressing him with "siz"'}; never curt, sarcastic, preachy or lecturing; for facts that change (visa rules, prices) say to check the official source. Else null.`;
  return gemini(env, { prompt, media, schema: ROUTE_SCHEMA, thinking: 'low', timeoutMs: 25000 });
}

// ---------- 4b. A calendar picture, schedule or list -> the days to add ----------
const CAL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { date: S(false), end_date: S(), title: S(), time: S(), end_time: S() }, required: ['date'] } },
    note: S(),
  },
  required: ['items'],
};

export function readCalendar(env, text, media, lang) {
  const L = LANG_NAME[lang] || LANG_NAME.uz;
  const prompt = `You read calendars for a senior executive in Tashkent. ${nowLine(env)}
${media.length ? 'The attachment is a calendar, schedule, timetable or list he sent (a photo, screenshot or document).' : ''}
His message: """${text || '(none, see attachment)'}"""

List every day that is marked for him: circled, highlighted, coloured, ticked, crossed or written in on the calendar, or listed in the schedule or his message.
- One item per marked day, or per marked range of days: a range (a trip 10-20 August, a holiday 1-5 May) is one item with date = its first day and end_date = its last day. A single day: end_date null.
- date "YYYY-MM-DD". Take the year from the picture; if it shows none, the next such date from today.
- title: what the day is, short, in ${L}, from the legend or colour key, the writing on the day, or his message ("Germaniya safari", "Taʼtil", "Kengash"). Null if nothing says what it is: never guess.
- time and end_time "HH:MM" only if written; else null.
- Never invent days. If you cannot see any marked days, return no items.
- Include every marked day, holidays too. Unmarked printed holidays and weekends are not marked days.
note: one short sentence in ${L} only when something is unclear (the year, what a colour means, a day you could not read); else null.`;
  return gemini(env, { prompt, media, schema: CAL_SCHEMA, thinkingBudget: 1024, timeoutMs: 30000 });
}

// ---------- 5. Translation ----------
export function translate(env, text, media, target, ownerLang) {
  const fallback = LANG_NAME[ownerLang] || LANG_NAME.uz;
  const prompt = `Translate for a busy executive in Tashkent.
${text ? `Text: """${text}"""` : 'Translate the text in the attached file (voice note, photo or document). If it is a photo of a document, translate all the text in it, keeping its structure.'}
Target language: ${target ? `the language with ISO code "${target}"` : `${fallback} if the text is in another language; if the text is already in ${fallback}, translate it into ${ownerLang === 'ru' ? 'Uzbek (Latin script)' : 'Russian'}`}.
Keep names, numbers, dates and formatting. Translate faithfully; do not add comments.
Return JSON: source_lang (ISO code), target_lang (ISO code), translation.`;
  return gemini(env, {
    prompt, media,
    schema: { type: 'OBJECT', properties: { source_lang: S(), target_lang: S(), translation: { type: 'STRING' } }, required: ['translation'] },
    timeoutMs: 40000,
  });
}

// ---------- 6. Letters ----------
const LETTER_SCHEMA = { type: 'OBJECT', properties: { subject: S(), body: { type: 'STRING' }, lang: S() }, required: ['body'] };

// name: his name as it should be signed (from his Telegram profile).
export function writeLetter(env, request, ownerLang, name = '') {
  const prompt = `You are the personal secretary of ${name || 'a senior executive'}, an executive based in Tashkent. Draft the letter he asks for.
His request: """${request}"""
${nowLine(env)}
Write it in the language he asks for; if he does not say, in ${LANG_NAME[ownerLang] || LANG_NAME.uz}. Use the tone that fits the recipient (official, business or friendly).
Ready to send: a greeting, a clear body, a polite closing and ${name ? `his name "${name}"` : 'a placeholder for his name, [ism]'} (add a surname only if he gives one). Where a fact you need is missing, write a short placeholder in square brackets, like [sana].
Plain text, no markdown.
Return JSON: subject (a short subject line, or null for a personal message), body, lang (ISO code).`;
  return gemini(env, { prompt, schema: LETTER_SCHEMA, temperature: 0.5, timeoutMs: 40000 });
}

export function reviseLetter(env, letter, instruction) {
  const prompt = `You are the personal secretary of a senior executive. Here is a letter you drafted:
Subject: ${letter.subject || '(none)'}
"""${letter.body}"""

His instruction: """${instruction}"""
Rewrite the letter following the instruction (it may ask to change content, tone, length, or to translate it). Keep everything else.
Plain text, no markdown. Return JSON: subject, body, lang (ISO code).`;
  return gemini(env, { prompt, schema: LETTER_SCHEMA, temperature: 0.4, timeoutMs: 40000 });
}

// ---------- 7. A date and time from free text ("12-noyabr 07:40", "завтра в 9") ----------
export function parseWhen(env, text) {
  const prompt = `${nowLine(env)}
Read the date and time in this message (Tashkent time; resolve relative dates from now): """${text}"""
Return JSON: date "YYYY-MM-DD" or null, time "HH:MM" or null.`;
  return gemini(env, { prompt, schema: { type: 'OBJECT', properties: { date: S(), time: S() } }, thinking: 'low', timeoutMs: 15000 });
}

// ---------- 8. A ticket, booking confirmation or boarding pass -> the real flights (for reminders) ----------
const TICKET_SCHEMA = {
  type: 'OBJECT',
  properties: {
    is_ticket: { type: 'BOOLEAN' },
    booking_ref: S(), passenger: S(),
    flights: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { flight_number: S(), airline: S(), from_city: S(), from_iata: S(), to_city: S(), to_iata: S(), departure_local: S(), arrival_local: S(), departure_tz: S() },
      },
    },
    hotel: S(), check_in: S(), check_out: S(),
  },
  required: ['is_ticket'],
};
export function parseTicket(env, media, lang = 'uz') {
  const prompt = `Read the attached document. Is it an air ticket, e-ticket, itinerary receipt, booking confirmation, boarding pass or hotel voucher?
Return JSON: is_ticket; booking_ref; passenger; flights (every flight segment in order: flight_number like "HY 271", airline, from_city and to_city in ${lang === 'ru' ? 'Russian' : 'Uzbek (Latin script)'}, from_iata, to_iata, departure_local and arrival_local as "YYYY-MM-DDTHH:MM" in the local time printed on the document, departure_tz: the IANA time zone of the departure airport, like "Asia/Tashkent" or "Europe/Istanbul"); hotel, check_in, check_out ("YYYY-MM-DD") for a hotel voucher.
Copy what is printed; never guess a time. Use null for anything not on the document.`;
  return gemini(env, { prompt, media, schema: TICKET_SCHEMA, timeoutMs: 40000 });
}
