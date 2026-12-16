// Draws sample pictures to a folder, to look at them: node scripts/preview.mjs <out-dir>
import fs from 'node:fs';
import { optionsSvg, yearSvg, welcomeSvg, tripSvg, agendaSvg, bannerSvg } from '../src/draw.js';
import { nodePng } from '../test/png-node.mjs';
const out = process.argv[2] || '.';
const save = async (name, svg) => { const t = performance.now(); const png = await nodePng(svg); fs.writeFileSync(`${out}/${name}.png`, png); console.log(name, png.length, 'bytes', Math.round(performance.now() - t), 'ms'); };
await save('options', optionsSvg({ title: 'Toshkent → Istanbul', sub: '30-dekabr – 3-yanvar · 4 kecha · 2 yoʻlovchi', tag: 'tavsiya', options: [
  { n: 1, name: 'flydubai', code: 'FZ 1946', price: '278 USD', priceNote: '2 kishi uchun', dep: '04:20', arr: '11:40', dur: '9 soat 20 daq', stops: '1 ta qoʻnish', date: '30-dekabr', back: 'Qaytish: 3-yanvar, 23:10 · toʻgʻri reys' },
  { n: 2, name: 'Centrum Air', code: 'C6 301', price: '322 USD', priceNote: '2 kishi uchun', dep: '10:55', arr: '13:30', dur: '5 soat 35 daq', stops: 'toʻgʻri reys', direct: true, date: '30-dekabr', back: 'Qaytish: 3-yanvar, 16:00 · toʻgʻri reys', best: true },
  { n: 3, name: 'Uzbekistan Airways', code: 'HY 273', price: '1 402 USD', priceNote: '2 kishi uchun', dep: '16:50', dur: '5 soat 20 daq', stops: 'toʻgʻri reys', direct: true, date: '29-dekabr (-1)', dateOff: true, back: 'Qaytish: 3-yanvar, 12:30 · toʻgʻri reys' }] }));
await save('options-ru', optionsSvg({ title: 'Ташкент → Гуанчжоу', sub: '15 марта · в одну сторону · 1 пассажир', tag: 'рекомендую', options: [
  { n: 1, name: 'China Southern Airlines', code: 'CZ 6028', price: '412 USD', dep: '23:55', arr: '09:10', dur: '6 ч 15 мин', stops: 'прямой', direct: true, date: '15 марта', best: true },
  { n: 2, name: 'Air Astana', code: 'KC 128', price: '455 USD', dep: '07:05', arr: '21:30', dur: '11 ч 25 мин', stops: '2 пересадки', date: '15 марта' }] }));
const M = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
const months = []; for (let i = 0; i < 12; i++) { const y = 2026 + Math.floor((11 + i) / 12), m = ((11 + i) % 12) + 1; months.push({ y, m, name: m === 1 || i === 0 ? `${M[m - 1]} ${y}` : M[m - 1] }); }
await save('year', yearSvg({ title: 'Dekabr 2026 – Noyabr 2027', months, today: '2026-12-16', more: (n) => `+ yana ${n} ta`, marks: [
  { from: '2027-01-25', title: 'Dubay ✈️', when: '25-yanvar' }, { from: '2027-03-08', title: 'Xotin-qizlar bayrami', when: '8-mart' }, { from: '2027-03-21', title: 'Navroʻz', when: '21-mart' },
  { from: '2027-06-05', to: '2027-06-10', title: 'Yaponiya', when: '5 – 10-iyun' }, { from: '2027-08-10', to: '2027-08-15', title: 'Germaniya', when: '10 – 15-avgust' }, { from: '2027-10-14', title: 'Kengash', when: '14-oktabr' }] }));
await save('month', yearSvg({ title: 'Yanvar 2027', months: [{ y: 2027, m: 1, name: 'Yanvar 2027' }], today: '2027-01-05', marks: [{ from: '2027-01-25', to: '2027-01-28', title: 'Dubay', when: '25 – 28-yanvar' }] }));
await save('welcome', welcomeSvg({ hello: 'Assalomu alaykum!', sub: 'Shaxsiy yordamchingiz', tiles: [['Safarlarim', 'Reyslar, mehmonxonalar,', 'bronlar, hujjatlar'], ['Kotib', 'Taqvim, eslatmalar,', 'tarjimalar, xatlar']] }));
await save('welcome-ru', welcomeSvg({ hello: 'Здравствуйте!', sub: 'Ваш личный помощник', tiles: [['Поездки', 'Рейсы, отели,', 'брони, документы'], ['Секретарь', 'Календарь, напоминания,', 'переводы, письма']] }));
await save('trip-request', tripSvg({ heading: 'Soʻrovingizni tekshiring', code: 'T-0009', from: 'Toshkent', to: 'Guanchjou', rows: [['Sanalar', '15-mart – 20-mart (5 kecha)'], ['Yoʻlovchilar', '?', true], ['Parvoz', 'ertalabki reys, toʻgʻri reys boʻlsa yaxshi, biznes klass'], ['Bagaj', 'tarifga koʻra (Aviasales’da koʻrsatiladi)'], ['Mehmonxona', 'belgilanmagan'], ['Byudjet', 'belgilanmagan']] }));
await save('trip-status', tripSvg({ heading: 'Joriy safar', code: 'T-0009', from: 'Toshkent', to: 'Guanchjou', badge: 'variantlar tayyor', rows: [['Sanalar', '15-mart – 20-mart (5 kecha)']], steps: [
  { label: 'Tasdiqlashingiz kutilmoqda', state: 'done' }, { label: 'Variantlar qidirilmoqda', state: 'done' }, { label: 'Variantlar tayyor, tanlov sizda', state: 'done' }, { label: 'Bron qilishingiz kutilmoqda', state: 'now' }, { label: 'Bron qilindi', state: 'next' }, { label: 'Safar yakunlandi', state: 'next' }] }));
await save('trip-booked', tripSvg({ heading: 'Bron qilindi', code: 'T-0009', from: 'Toshkent', to: 'Istanbul', badge: 'bron qilindi', badgeColor: 'green', rows: [['Ketish', '5-yanvar, 10:55 · yoʻlda 5 soat 35 daq'], ['Reys', 'Centrum Air · C6 301'], ['Qaytish', '9-yanvar, 16:00 · toʻgʻri reys'], ['Jami', '161 USD']] }));
await save('agenda', agendaSvg({ title: 'Shaxsiy kotib', sub: 'Bugun va ertaga', more: (n) => `+ yana ${n} ta`, days: [
  { label: 'Bugun, chorshanba, 16-dekabr', items: [{ time: '15:00', title: 'Investorlar bilan uchrashuv', note: 'Hilton mehmonxonasi', kind: 'event' }, { time: '15:30', title: 'Bank bilan qoʻngʻiroq', note: '15:30–16:00', kind: 'event' }, { time: '20:00', title: 'Dori ichish', note: 'har kuni', kind: 'reminder' }] },
  { label: 'Ertaga, payshanba, 17-dekabr', items: [{ time: '07:25', title: 'Reys: Toshkent → Frankfurt', note: 'T-0002', kind: 'flight' }, { time: '', title: 'Yaponiya', note: '17 – 22-dekabr', kind: 'event' }] }] }));
await save('agenda-empty', agendaSvg({ title: 'Bugun, chorshanba, 16-dekabr', days: [], empty: 'Bu kunlarga rejalar yoʻq.' }));
await save('banner', bannerSvg({ title: 'Safarlarim', sub: 'Reyslar, mehmonxonalar, bronlar' }));
