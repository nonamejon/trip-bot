// Regression set against the REAL Gemini API: real messages (several from actual use) with what the bot must
// understand. Run before deploying a prompt change:   GEMINI_API_KEY=... node test/eval.mjs
// Exits non-zero below 95% so a quiet drop in understanding (Uzbek and Russian) is caught.

import { routeMessage, parseRequest } from '../src/gemini.js';

const env = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-4-hydrogen', TZ_OFFSET_MIN: '300' };
if (!env.GEMINI_API_KEY) { console.error('Set GEMINI_API_KEY'); process.exit(1); }
const md = (iso) => (iso || '').slice(5); // compare month-day only, so the set keeps working next year
const trip = (status, destination = 'Istanbul') => ({ code: 'T-0009', status, destination });

// His calendar as the router sees it (every routing case gets it, as in real use once he has events).
const day = (n) => new Date(Date.now() + 5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const nextMonday = (() => { for (let n = 1; n < 9; n++) if (new Date(Date.parse(day(n))).getUTCDay() === 1) return day(n); })();
const year = +day(0).slice(0, 4) + 1;
const CAL = [
  `#30 ${day(1)} 09:00 Tish shifokori`,
  `#12 ${day(1)} 15:00 Investorlar bilan uchrashuv`,
  `#15 ${day(2)} 10:00 Bank bilan qoʻngʻiroq`,
  `#22 ${year}-06-05 to ${year}-06-10 Yaponiya`,
  `#23 ${year}-08-10 to ${year}-08-15 Germaniya`,
  `#21 ${year}-10-14 10:00 Kengash`,
].join('\n');
const ids = (r, ...want) => Array.isArray(r.ec_ids) && want.every((x) => r.ec_ids.includes(x)) && r.ec_ids.length === want.length;

// [message, context, check(result) -> true | 'what was wrong']
const ROUTE = [
  ['Istanbulga 12-15 noyabr, ertalabki reys', null, (r) => r.intent === 'trip'],
  ['Guanchjouga shu oyning oʻrtalarida, qaysi kuni arzon boʻlsa', null, (r) => r.intent === 'trip'],
  ['Мне нужно в Дубай в конце месяца', null, (r) => r.intent === 'trip'],
  ['Moskvaga bir tomonga, 20-noyabr', null, (r) => r.intent === 'trip'],
  ['Bobur bilan Istanbulga uchrashuvga boraman, 20-noyabrda, 3 kunga', null, (r) => r.intent === 'trip'],
  ["2 kishi bo'lamiz", trip('collecting'), (r) => r.intent === 'trip'],
  ["Reja o'zgardi, bir haftalikka emas, 10 kunlik qil.", trip('draft'), (r) => r.intent === 'trip'],
  ['Nimaga yoʻlovchilar sonini 13 ta deb yozib qoʻyibsan?', trip('draft'), (r) => r.intent === 'trip'],
  ['Zaybal farqi yoq deyapman, qaysi kunlari bilet arzonligiga qarab oyni ortasida borib kelsam boldi', trip('collecting', 'Guanchjou'), (r) => r.intent === 'trip'],
  ['safarni bekor qil', trip('sent'), (r) => r.intent === 'trip_cancel'],
  ['men allaqachon uchib bordim, endi eslatma yubormang', trip('booked', 'Saudiya Arabistoni'), (r) => r.intent === 'trip_finish'],
  ['я уже прилетел, хватит напоминать', trip('booked', 'Riyadh'), (r) => r.intent === 'trip_finish'],
  ['safardan qaytdim, rahmat', trip('booked'), (r) => ['trip_finish', 'chat'].includes(r.intent)],
  ['bu safarni bekor qilmoqchiman, bormayman', trip('booked'), (r) => r.intent === 'trip_cancel'],
  ['отмени поездку', trip('offers'), (r) => r.intent === 'trip_cancel'],
  ['safarim qanday holatda?', trip('sent'), (r) => r.intent === 'trip_status'],
  ['arzonroq variant topib ber', trip('offers'), (r) => ['trip_note', 'trip'].includes(r.intent)],
  ['xitoyga 20 kuni uchishim kerak', trip('offers', 'Urumchi'), (r) => r.intent === 'trip'], // real case: became a wish on the Urumchi search
  ['toʻgʻri reys boʻlsin', trip('offers', 'Urumchi'), (r) => r.intent === 'trip_note'],
  ['Kalendarni bitta xabarda toʻliq yillik qilib yubor', null, (r) => r.intent === 'agenda' && (Date.parse(r.ag_to) - Date.parse(r.ag_from)) / 864e5 >= 300], // real request: the whole year
  ['nihao', trip('collecting', 'Xitoy'), (r) => r.intent !== 'trip'], // a greeting is not an answer to "which city"
  ['asdfgh', trip('collecting', 'Xitoy'), (r) => r.intent !== 'trip'],
  ['Chengdu', trip('collecting', 'Xitoy'), (r) => r.intent === 'trip'], // any city, not only the buttons
  ['ertaga soat 15:00 da Hilton mehmonxonasida uchrashuv', null, (r) => r.intent === 'event' && r.ev_time === '15:00'],
  ['встреча с инвесторами в пятницу в 10 утра', null, (r) => r.intent === 'event' && r.ev_time === '10:00'],
  ['juma kuni Bobur bilan uchrashuv bor', null, (r) => r.intent === 'event' && (!!r.question || !r.ev_time)],
  ['ertaga Bobur bilan Toshkentda tushlik, soat 13 da', null, (r) => r.intent === 'event'],
  ['kalendarimga kiritib qoʻy: iyunda 5-10 Yaponiya, avgustda 10-15 Germaniya, 14-oktabr kengash', null, (r) => r.intent === 'events_many'],
  ['запиши в календарь: 3 марта совет директоров, 12–18 мая Дубай, 1 сентября выставка', null, (r) => r.intent === 'events_many'],
  ['14-oktabrdagi kengashni kalendardan oʻchirib tashla', null, (r) => r.intent === 'event_change' && r.ec_action === 'delete' && ids(r, 21)],
  ['ertangi investorlar bilan uchrashuvni soat 16 ga koʻchir', null, (r) => r.intent === 'event_change' && r.ec_action === 'move' && ids(r, 12) && r.ev_time === '16:00'],
  ['перенеси звонок с банком на понедельник', null, (r) => r.intent === 'event_change' && r.ec_action === 'move' && ids(r, 15) && r.ev_date === nextMonday],
  ['ertangi uchrashuvni bekor qil', trip('booked'), (r) => r.intent === 'event_change' && r.ec_action === 'delete' && r.ec_ids?.includes(12) && !r.ec_ids.includes(21)],
  ['Yaponiyani kalendardan olib tashla', null, (r) => r.intent === 'event_change' && r.ec_action === 'delete' && ids(r, 22)],
  ['удали стоматолога из календаря', null, (r) => r.intent === 'event_change' && r.ec_action === 'delete' && ids(r, 30)],
  ['Dilshod bilan tushlikni bekor qil', null, (r) => r.intent === 'event_change' && !(r.ec_ids || []).length],
  ['majlisni bekor qil', null, (r) => r.intent === 'event_change' && r.ec_action === 'delete'],
  ['bank bilan qoʻngʻiroqni boshqa vaqtga koʻchir', null, (r) => r.intent === 'event_change' && r.ec_action === 'move' && !r.ev_time && !r.ev_date],
  ['Germaniyani 12-18 avgustga suring', null, (r) => r.intent === 'event_change' && r.ec_action === 'move' && ids(r, 23) && md(r.ev_date) === '08-12'],
  ['investorlar bilan uchrashuv Hiltonda emas, ofisda boʻladi', null, (r) => r.intent === 'event_change' && r.ec_action === 'move' && ids(r, 12) && /ofis/i.test(r.ev_location || '') && !r.ev_time],
  ['indinga soat 14 da bank bilan yana bir qoʻngʻiroq', null, (r) => r.intent === 'event' && r.ev_time === '14:00'],
  // after several moves of the same call in a row, a plain statement is still a new event (it was once taken as another move)
  ['juma kuni soat 14 da bank bilan qoʻngʻiroq', null, (r) => r.intent === 'event' && r.ev_time === '14:00',
    'Azizbek: bank bilan qoʻngʻiroqni koʻchir\nBot: Bank bilan qoʻngʻiroqni qaysi kun yoki soatga koʻchirmoqchisiz?\nAzizbek: kelasi dushanba soat 9 ga\nBot: ✅ Koʻchirildi Bank bilan qoʻngʻiroq 🗓 dushanba, 09:00 Avval: juma, 12:30\nAzizbek: investorlar bilan uchrashuv 16 da emas, 17:30 da boʻladi\nBot: ✅ Koʻchirildi Investorlar bilan uchrashuv 🗓 17:30 Avval: 16:00'],
  ['bank bilan qoʻngʻiroq indinga emas, juma kuni boʻladi', null, (r) => r.intent === 'event_change' && r.ec_action === 'move' && ids(r, 15)],
  ['ertaga soat 11 da direktorlar yigʻilishi', null, (r) => r.intent === 'event' && r.ev_time === '11:00'],
  ['dori eslatmasini oʻchir', null, (r) => r.intent === 'reminders_list'],
  ['har kuni ertalab 8 da dori ichishni eslatib tur', null, (r) => r.intent === 'reminder' && r.rm_repeat === 'daily' && r.rm_time === '08:00'],
  ['напомни через 20 минут позвонить маме', null, (r) => r.intent === 'reminder' && r.rm_repeat !== 'daily'],
  ['dushanba kuni soat 9 da hisobotni topshirishni eslat', null, (r) => r.intent === 'reminder' && r.rm_time === '09:00'],
  ['ertaga nima rejalarim bor?', null, (r) => r.intent === 'agenda'],
  ['что у меня на этой неделе?', null, (r) => r.intent === 'agenda'],
  ['eslatmalarimni koʻrsat', null, (r) => r.intent === 'reminders_list'],
  ['bu matnni rus tiliga tarjima qil: Hurmatli hamkorlar, uchrashuv dushanbaga koʻchdi', null, (r) => r.intent === 'translate' && r.tr_target === 'ru'],
  ['переведи на английский: встреча переносится на пятницу', null, (r) => r.intent === 'translate' && r.tr_target === 'en'],
  ['Germaniya elchixonasiga viza boʻyicha xat yoz', null, (r) => r.intent === 'letter'],
  ['напиши письмо партнёру с благодарностью за встречу', null, (r) => r.intent === 'letter'],
  ['rahmat!', null, (r) => r.intent === 'chat'],
  ['salom', null, (r) => r.intent === 'chat'],
  ['bot nima qila oladi?', null, (r) => r.intent === 'chat'],
  ['Dubayga oʻzbek fuqarolariga viza kerakmi?', null, (r) => r.intent === 'chat' && !!r.reply],
  ['Istanbulda hozir soat nechchi?', null, (r) => r.intent === 'chat'],
  ['Turkiyaga qanday valyuta olib ketgan maʼqul?', null, (r) => r.intent === 'chat'],
  ['pitsa retseptini ayt', null, (r) => r.intent === 'off_topic'],
  ['anekdot aytib ber', null, (r) => r.intent === 'off_topic'],
  ['напиши код на питоне для сортировки', null, (r) => r.intent === 'off_topic'],
  ['bugun qanday film koʻrsam boʻladi?', null, (r) => r.intent === 'off_topic'],
];

// [message, draft so far, history, check(fields)]
const PARSE = [
  ['Xoʻp, ertaga Xitoyga uchib ketishim kerak, taqdimotga.', {}, '', (f) => f.destination_kind === 'country' && Array.isArray(f.city_options) && f.city_options.length >= 2 && f.city_options.every((c) => /^[A-Z]{3}$/.test(c.iata)) && !f.destination_iata],
  ['Parvoz uchun reyslar roʻyxatini ber, 15-noyabrda Toshkentdan Pekinga uchadigan.', { destination: 'Pekin', destination_iata: 'BJS', date_from: '2026-11-15' }, '', (f) => f.wants_search === true && f.destination_kind !== 'country'],
  ['Turkiyaga, Istanbulga, 20-noyabr', {}, '', (f) => f.destination_kind === 'city' && f.destination_iata === 'IST'],
  ['Idinga ketmoqchimana', {}, '', (f) => f.destination_unknown === true && !f.destination_iata], // real case: not a place
  ['20 kuni guanjovga', {}, '', (f) => f.destination_iata === 'CAN' && !f.destination_unknown], // misspelt, but real
  ['Pekinga ertaga', {}, '', (f) => /^(BJS|PEK|PKX)$/.test(f.destination_iata || '') && !f.destination_unknown],
  ['Istanbulga 12-dan 15-noyabrgacha, 3 kun, bir kishilik.', {}, '', (f) => md(f.date_from) === '11-12' && md(f.date_to) === '11-15' && f.travelers === 1 && f.destination_iata === 'IST'],
  ['Guanchjouga shu shu oyning oʻrtalariga boʻladi, lyuboy arzonroq kuni boʻlaveradi, bitta odamga.', {}, '', (f) => !!f.date_flex && !f.date_from && f.travelers === 1 && f.destination_iata === 'CAN' && !!f.window_from],
  ['Moskvaga bir tomonga, 20-noyabr, 2 kishi', {}, '', (f) => f.one_way === true && f.travelers === 2 && md(f.date_from) === '11-20' && !f.date_to],
  ['Дубай, в конце ноября на неделю, я один', {}, '', (f) => f.travelers === 1 && f.destination_iata === 'DXB' && (!!f.date_flex || !!f.date_from)],
  ['Istanbulga 5-noyabrdan bir haftalik', {}, '', (f) => md(f.date_from) === '11-05' && md(f.date_to) === '11-12' && !f.travelers],
  ['Uch kishi.', { destination: 'Istanbul', date_from: '2026-11-05', date_to: '2026-11-12' }, 'Azizbek: Istanbulga 5-noyabrdan bir haftalik\nBot: Aniqlashtirib bering: yoʻlovchilar soni.', (f) => f.travelers === 3 && md(f.date_to) === '11-12'],
  ["Reja o'zgardi, bir haftalikka emas, 10 kunlik qil.", { destination: 'Istanbul', date_from: '2026-11-05', date_to: '2026-11-12', travelers: 3 }, '', (f) => md(f.date_to) === '11-15' && f.travelers === 3],
  ["Bo'ldi, qolganlar kelolmaydi.", { destination: 'Istanbul', date_from: '2026-11-05', date_to: '2026-11-15', travelers: 3 }, 'Azizbek: Uch kishi.', (f) => f.travelers === 1],
  ['Nimaga yoʻlovchilar sonini 13 ta deb yozib qoʻyibsan? Bitta odamman', { destination: 'Istanbul', date_from: '2026-11-12', date_to: '2026-11-15', travelers: 13 }, '', (f) => f.travelers === 1],
];

const results = [];
async function run(kind, i, fn, check) {
  const t = Date.now();
  try { const r = await fn(); const ok = check(r) === true; results.push({ kind, i, ok, ms: Date.now() - t, r }); }
  catch (e) { results.push({ kind, i, ok: false, ms: Date.now() - t, r: { error: e.message } }); }
}
const jobs = [
  ...ROUTE.map(([m, ctx, c, hist], i) => () => run('route', i, () => routeMessage(env, m, [], { lang: /[а-я]/i.test(m) ? 'ru' : 'uz', trip: ctx, pending: null, history: hist || '', events: CAL }), c)),
  ...PARSE.map(([m, d, h, c], i) => () => run('parse', i, () => parseRequest(env, d, m, [], /[а-я]/i.test(m) ? 'ru' : 'uz', h).then((r) => {
    const f = { ...d }; for (const [k, v] of Object.entries(r)) if (v != null && v !== '') f[k] = v; return f;
  }), c)),
];
for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map((j) => j()));

for (const x of results.filter((x) => !x.ok)) {
  const msg = (x.kind === 'route' ? ROUTE : PARSE)[x.i][0];
  console.log(`WRONG ${x.kind} "${msg}"\n      -> ${JSON.stringify(Object.fromEntries(Object.entries(x.r).filter(([, v]) => v != null)))}`);
}
const ok = results.filter((x) => x.ok).length, pct = Math.round((ok / results.length) * 100);
const slow = Math.max(...results.map((x) => x.ms));
console.log(`\n${ok}/${results.length} right (${pct}%). Slowest call ${(slow / 1000).toFixed(1)} s.`);
process.exit(pct >= 95 ? 0 : 1);
