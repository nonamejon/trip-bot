// The bot's pictures, written as SVG: the flight options, the year calendar, the welcome banner.
// Pure text in, SVG text out (png.js turns it into a PNG). Telegram shows a photo the same way in every app, old or
// new, phone or web, which its own rich layouts (tables, widgets) do not. One dark style for all, so a picture looks
// the same on a light and a dark chat.

import { CHARS, WIDTHS } from './fontw.js';

const W = 400; // drawing width; png.js scales it up
const C = { bg: '#1c2733', card: '#243240', line: '#3b4b5d', text: '#ffffff', hint: '#93a1b0', blue: '#5aa7f0', amber: '#f1b45c', green: '#4cc38a', badge: '#34465a' };
const PALETTE = ['#e5484d', '#f5a524', '#30a46c', '#4c6ef5', '#9b5de5', '#12a594', '#e93d82', '#7c8ea3'];

const INDEX = new Map([...CHARS].map((c, i) => [c, i]));
// Only letters the font has (Latin, Cyrillic, punctuation); emoji and other scripts are left out.
export const clean = (s) => [...String(s ?? '').replace(/[‘`´]/g, '’')].filter((c) => INDEX.has(c)).join('').replace(/\s+/g, ' ').trim();
// True when nothing of the text is lost in a picture (a city in Chinese letters cannot be drawn: the text card is used).
export const drawable = (s) => { const t = String(s ?? '').replace(/\p{Extended_Pictographic}|\uFE0F|\u200D|\s/gu, ''); return clean(t).length === t.length; };
const width = (s, size, weight = 400) => { let w = 0; for (const c of s) w += WIDTHS[weight][INDEX.get(c)] || 0; return (w * size) / 1000; };
// Cut with "…" to fit a width.
function fit(s, size, weight, max) {
  s = clean(s);
  if (width(s, size, weight) <= max) return s;
  while (s.length > 1 && width(s + '…', size, weight) > max) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}
// True when most of the text can be drawn (a title with one odd letter still reads; one in other letters does not).
export const legible = (s) => { const t = String(s ?? '').replace(/\p{Extended_Pictographic}|\uFE0F|\u200D|\s/gu, ''); return clean(t).length >= t.length * 0.8; };
// Break into at most `max` lines of a width; the last line is cut with "…".
function wrap(s, size, weight, w, max = 2) {
  const words = clean(s).split(' '), lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const next = cur ? cur + ' ' + words[i] : words[i];
    if (width(next, size, weight) <= w || !cur) { cur = next; continue; }
    if (lines.length === max - 1) { cur = fit(cur + ' ' + words.slice(i).join(' '), size, weight, w); break; }
    lines.push(cur); cur = words[i];
  }
  lines.push(fit(cur, size, weight, w));
  return lines;
}
const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const text = (px, py, s, { size = 14, weight = 400, fill = C.text, anchor = 'start' } = {}) =>
  `<text x="${r1(px)}" y="${r1(py)}" font-family="Inter" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${x(s)}</text>`;
const r1 = (n) => Math.round(n * 10) / 10;
const svg = (h, body, defs = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Math.ceil(h)}" viewBox="0 0 ${W} ${Math.ceil(h)}">${defs}${body}</svg>`;
// A small plane pointing right, centred on 0,0 (about 20 wide).
const PLANE = 'M10 0 C10 -1.2 8 -1.7 5.6 -1.7 L2 -1.7 L-3.4 -9 L-5.6 -9 L-2.6 -1.7 L-6.6 -1.7 L-8.4 -4 L-10 -4 L-8.9 0 L-10 4 L-8.4 4 L-6.6 1.7 L-2.6 1.7 L-5.6 9 L-3.4 9 L2 1.7 L5.6 1.7 C8 1.7 10 1.2 10 0 Z';

// ---------- flight options ----------
// { title, sub, tag, options: [{ n, name, code, price, priceNote, dep, arr, arrNote, dur, stops, direct, date, dateOff, back, best }] }
export function optionsSvg(d) {
  const out = [], P = 16, CW = W - 2 * P;
  out.push(text(P + 2, 36, fit(d.title, 21, 700, CW - 34), { size: 21, weight: 700 }));
  out.push(`<path d="${PLANE}" transform="translate(${W - P - 14} 29) scale(1.05)" fill="${C.blue}"/>`);
  if (d.sub) out.push(text(P + 2, 57, fit(d.sub, 13.5, 400, CW - 4), { size: 13.5, fill: C.hint }));
  let y = d.sub ? 74 : 54;
  for (const o of d.options) {
    const h = o.back ? 124 : 100, L = P + 14, R = W - P - 14;
    out.push(`<rect x="${P}" y="${y}" width="${CW}" height="${h}" rx="14" fill="${C.card}"${o.best ? ` stroke="${C.blue}" stroke-width="2"` : ''}/>`);
    if (o.best && d.tag) { // a tab on the top edge: "tavsiya"
      const t = clean(d.tag), tw = width(t, 11, 600) + 16;
      out.push(`<rect x="${r1(R - tw + 4)}" y="${y - 9}" width="${r1(tw)}" height="18" rx="9" fill="${C.blue}"/>`, text(R + 4 - tw / 2, y + 4, t, { size: 11, weight: 600, anchor: 'middle' }));
    }
    // number, airline, flight number, price
    out.push(`<circle cx="${L + 11}" cy="${y + 26}" r="11" fill="${o.best ? C.blue : C.badge}"/>`, text(L + 11, y + 30.5, String(o.n), { size: 12.5, weight: 700, anchor: 'middle' }));
    const price = clean(o.price), pw = width(price, 19, 700);
    out.push(text(R, y + 33, price, { size: 19, weight: 700, anchor: 'end' }));
    if (o.priceNote) out.push(text(R, y + 48, fit(o.priceNote, 11, 400, 120), { size: 11, fill: C.hint, anchor: 'end' }));
    const room = R - pw - 12 - (L + 31), code = clean(o.code || '');
    let ns = 16, name = clean(o.name), showCode = !!code;
    const need = () => width(name, ns, 600) + (showCode ? width(code, ns - 3, 400) + 7 : 0);
    while (need() > room && ns > 13.5) ns -= 0.5;
    if (need() > room) { name = fit(name, ns, 600, room - (showCode ? width(code, ns - 3, 400) + 7 : 0)); }
    out.push(text(L + 31, y + 31.5, name, { size: ns, weight: 600 }));
    if (showCode) out.push(text(L + 31 + width(name, ns, 600) + 7, y + 31.5, code, { size: ns - 3, fill: C.hint }));
    // times with the line between them: time in the air above it, stops below it
    const dep = clean(o.dep), arr = clean(o.arr || ''), ty = y + 76;
    out.push(text(L, ty, dep, { size: 22, weight: 700 }));
    if (arr) out.push(text(R, ty, arr, { size: 22, weight: 700, anchor: 'end' }));
    if (arr && o.arrNote) out.push(text(R, ty + 17, fit(o.arrNote, 12, 400, 110), { size: 12, fill: C.hint, anchor: 'end' }));
    const x1 = L + width(dep, 22, 700) + 12, x2 = R - (arr ? width(arr, 22, 700) + 12 : 0), mid = (x1 + x2) / 2, ly = ty - 8;
    out.push(`<path d="M${r1(x1)} ${ly} H${r1(x2)}" stroke="${C.line}" stroke-width="1.5" stroke-linecap="round"/>`,
      `<circle cx="${r1(x1)}" cy="${ly}" r="2.5" fill="${C.line}"/>`,
      arr ? `<circle cx="${r1(x2)}" cy="${ly}" r="2.5" fill="${C.line}"/>` : `<path d="${PLANE}" transform="translate(${r1(x2 - 6)} ${ly}) scale(0.7)" fill="${C.hint}"/>`);
    if (o.dur) out.push(text(mid, ly - 7, fit(o.dur, 12, 400, x2 - x1 - 12), { size: 12, fill: C.hint, anchor: 'middle' }));
    if (o.stops) out.push(text(mid, ly + 16, fit(o.stops, 12, 600, x2 - x1 - 12), { size: 12, weight: 600, fill: o.direct ? C.blue : C.amber, anchor: 'middle' }));
    if (o.date) out.push(text(L, ty + 17, fit(o.date, 12, 400, 110), { size: 12, fill: o.dateOff ? C.amber : C.hint }));
    if (o.back) out.push(`<path d="M${L} ${y + 101} H${R}" stroke="${C.line}" stroke-width="1" stroke-dasharray="2 4"/>`, text(L, y + 116, fit(o.back, 12.5, 400, CW - 28), { size: 12.5, fill: C.hint }));
    y += h + (o.best ? 14 : 10);
  }
  const H = y + 6;
  return svg(H, `<rect width="${W}" height="${Math.ceil(H)}" fill="${C.bg}"/>` + out.join(''));
}

// ---------- calendar: several months with the marked days ----------
// { title, months: [{ y, m (1-12), name }], marks: [{ from, to, title, when }] (ISO dates), today, more: (n) => "+ yana 3 ta" }
export function yearSvg(d) {
  const out = [], P = 14, GAP = 14, cols = d.months.length < 3 ? d.months.length : 3;
  const colW = (W - 2 * P - (cols - 1) * GAP) / cols, cell = Math.min(colW / 7, 24), rowH = cell + 0.6, fs = Math.min(10.2 * (cell / 16.3), 14);
  const marks = [...d.marks].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)).map((m, i) => ({ ...m, color: PALETTE[i % PALETTE.length] }));
  const iso = (y, m, day) => `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const markOf = (date) => marks.find((m) => date >= m.from && date <= (m.to || m.from));
  out.push(text(P + 2, 36, fit(d.title, 21, 700, W - 2 * P), { size: 21, weight: 700 }));
  let y = 58;
  for (let i = 0; i < d.months.length; i += cols) {
    const row = d.months.slice(i, i + cols);
    const weeksOf = ({ y: yy, m }) => Math.ceil((((new Date(Date.UTC(yy, m - 1, 1)).getUTCDay() + 6) % 7) + new Date(Date.UTC(yy, m, 0)).getUTCDate()) / 7);
    const weeks = Math.max(...row.map(weeksOf));
    row.forEach((mo, c) => {
      const x0 = P + c * (colW + GAP), first = (new Date(Date.UTC(mo.y, mo.m - 1, 1)).getUTCDay() + 6) % 7, n = new Date(Date.UTC(mo.y, mo.m, 0)).getUTCDate();
      out.push(text(x0 + 2, y + 12, fit(mo.name, 13.5, 600, colW), { size: 13.5, weight: 600 }));
      const top = y + 22, at = (day) => { const k = first + day - 1; return [x0 + (k % 7) * cell, top + Math.floor(k / 7) * rowH]; };
      // the coloured shapes first: one pill for each run of days of the same mark in a week
      for (let day = 1; day <= n; day++) {
        const m = markOf(iso(mo.y, mo.m, day));
        if (!m) continue;
        let end = day;
        while (end < n && (first + end) % 7 !== 0 && markOf(iso(mo.y, mo.m, end + 1)) === m) end++;
        const [ax, ay] = at(day);
        out.push(`<rect x="${r1(ax + 0.6)}" y="${r1(ay + 0.6)}" width="${r1((end - day + 1) * cell - 1.2)}" height="${r1(cell - 1.2)}" rx="${r1((cell - 1.2) / 2)}" fill="${m.color}"/>`);
        day = end;
      }
      for (let day = 1; day <= n; day++) {
        const date = iso(mo.y, mo.m, day), [ax, ay] = at(day), marked = !!markOf(date);
        if (date === d.today && !marked) out.push(`<circle cx="${r1(ax + cell / 2)}" cy="${r1(ay + cell / 2)}" r="${r1(cell / 2 - 0.8)}" fill="none" stroke="${C.text}" stroke-width="1"/>`);
        out.push(text(ax + cell / 2, ay + cell / 2 + fs * 0.36, String(day), { size: r1(fs), weight: marked || date === d.today ? 700 : 400, fill: marked || date === d.today ? C.text : C.hint, anchor: 'middle' }));
      }
    });
    y += 22 + weeks * rowH + 14;
  }
  // what each colour is
  const MAX = 12;
  if (marks.length) { out.push(`<path d="M${P} ${r1(y)} H${W - P}" stroke="${C.line}" stroke-width="1"/>`); y += 12; }
  for (const m of marks.slice(0, MAX)) {
    const when = clean(m.when || ''), ww = when ? width('· ' + when, 13, 400) + 6 : 0, title = fit(m.title || '•', 13.5, 600, W - 2 * P - 22 - ww) || '•';
    out.push(`<circle cx="${P + 7}" cy="${r1(y + 7)}" r="5.5" fill="${m.color}"/>`, text(P + 22, y + 12, title, { size: 13.5, weight: 600 }));
    if (when) out.push(text(P + 22 + width(title, 13.5, 600) + 6, y + 12, '· ' + when, { size: 13, fill: C.hint }));
    y += 22;
  }
  if (marks.length > MAX && d.more) { out.push(text(P + 22, y + 12, clean(d.more(marks.length - MAX)), { size: 13, fill: C.hint })); y += 22; }
  const H = y + 8;
  return svg(H, `<rect width="${W}" height="${Math.ceil(H)}" fill="${C.bg}"/>` + out.join(''));
}

// ---------- welcome banner ----------
// { hello, sub, tiles: [[title, line1, line2], [title, line1, line2]] }
export function welcomeSvg(d) {
  const H = 214, out = [];
  out.push(`<rect width="${W}" height="${H}" fill="url(#sky)"/>`,
    `<circle cx="352" cy="-10" r="120" fill="#ffffff" opacity="0.04"/>`, `<circle cx="20" cy="230" r="90" fill="#ffffff" opacity="0.03"/>`,
    `<path d="M214 96 C 262 40, 318 30, 372 44" fill="none" stroke="url(#gold)" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="0.5 7"/>`,
    `<path d="${PLANE}" transform="translate(372 44) rotate(14) scale(1.5)" fill="#ffffff"/>`,
    `<circle cx="214" cy="96" r="3.5" fill="#f5c563"/>`);
  out.push(text(22, 52, fit(d.hello, 25, 700, 300), { size: 25, weight: 700 }), text(22, 76, fit(d.sub, 14, 400, 180), { size: 14, fill: '#b8c8da' }));
  const icons = [
    `<path d="${PLANE}" transform="rotate(-45) scale(0.95)" fill="#f5c563"/>`,
    `<rect x="-8.5" y="-7.5" width="17" height="16" rx="3.5" fill="none" stroke="#f5c563" stroke-width="1.8"/><path d="M-8.5 -2.5 H8.5 M-4 -10 V-5.5 M4 -10 V-5.5" stroke="#f5c563" stroke-width="1.8" stroke-linecap="round"/><circle cx="-3.5" cy="3" r="1.3" fill="#f5c563"/><circle cx="1.5" cy="3" r="1.3" fill="#f5c563"/>`,
  ];
  d.tiles.slice(0, 2).forEach(([title, a, b], i) => {
    const tx = 16 + i * 188, ty = 112, tw = 180;
    out.push(`<rect x="${tx}" y="${ty}" width="${tw}" height="86" rx="14" fill="#ffffff" opacity="0.09"/>`,
      `<g transform="translate(${tx + 24} ${ty + 25})">${icons[i]}</g>`,
      text(tx + 44, ty + 30.5, fit(title, 15.5, 700, tw - 54), { size: 15.5, weight: 700 }),
      text(tx + 14, ty + 54, fit(a, 12, 400, tw - 24), { size: 12, fill: '#c3d0de' }),
      text(tx + 14, ty + 71, fit(b, 12, 400, tw - 24), { size: 12, fill: '#c3d0de' }));
  });
  const defs = '<defs><linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d2240"/><stop offset="1" stop-color="#1d4a7a"/></linearGradient>'
    + '<linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f5c563"/><stop offset="1" stop-color="#ffe2a0"/></linearGradient></defs>';
  return svg(H, out.join(''), defs);
}

// ---------- one trip: the route, what is known about it, where it stands ----------
// { heading, code, from, to, badge, badgeColor ('blue' | 'green' | 'amber' | 'hint'), rows: [[label, value, warn]],
//   steps: [{ label, state: 'done' | 'now' | 'next' }] }
export function tripSvg(d) {
  const out = [], P = 16, CW = W - 2 * P, L = P + 14, R = W - P - 14;
  if (d.heading) out.push(text(P + 2, 30, fit(d.heading, 13, 400, CW - 80), { size: 13, fill: C.hint }));
  if (d.code) out.push(text(W - P - 2, 30, clean(d.code), { size: 13, fill: C.hint, anchor: 'end' }));
  // the route: from ······✈······ to
  const from = fit(d.from || '?', 22, 700, 150), to = d.to ? fit(d.to, 22, 700, 170) : '?', ry = 66;
  out.push(text(P + 2, ry, from, { size: 22, weight: 700 }), text(W - P - 2, ry, to, { size: 22, weight: 700, anchor: 'end', fill: d.to ? C.text : C.amber }));
  const x1 = P + 2 + width(from, 22, 700) + 12, x2 = W - P - 2 - width(to, 22, 700) - 12;
  if (x2 - x1 > 34) out.push(`<path d="M${r1(x1)} ${ry - 8} H${r1(x2)}" stroke="${C.line}" stroke-width="2" stroke-linecap="round" stroke-dasharray="0.5 6"/>`,
    `<rect x="${r1((x1 + x2) / 2 - 13)}" y="${ry - 18}" width="26" height="20" fill="${C.bg}"/>`, `<path d="${PLANE}" transform="translate(${r1((x1 + x2) / 2)} ${ry - 8}) scale(1.05)" fill="${C.blue}"/>`);
  let y = ry + 14;
  if (d.badge) {
    const b = clean(d.badge), col = C[d.badgeColor] || C.blue, bw = width(b, 11.5, 600) + 18;
    out.push(`<rect x="${P + 1}" y="${y}" width="${r1(bw)}" height="20" rx="10" fill="${col}" opacity="0.18"/>`, text(P + 1 + bw / 2, y + 14, b, { size: 11.5, weight: 600, fill: col, anchor: 'middle' }));
    y += 32;
  } else y += 4;
  const rows = (d.rows || []).filter((r) => r && r[1] != null && r[1] !== '');
  if (rows.length) {
    const laid = rows.map(([label, value, warn]) => { const lab = fit(label, 12.5, 400, 130); return { lab, warn, lines: wrap(value, 13.5, 600, CW - 28 - width(lab, 12.5, 400) - 14, 3) }; });
    const h = laid.reduce((a, r) => a + 13 + r.lines.length * 17, 0) + 8;
    out.push(`<rect x="${P}" y="${y}" width="${CW}" height="${h}" rx="14" fill="${C.card}"/>`);
    let ry2 = y + 4;
    laid.forEach((r, i) => {
      if (i) out.push(`<path d="M${L} ${r1(ry2)} H${R}" stroke="${C.line}" stroke-width="0.7" opacity="0.6"/>`);
      out.push(text(L, ry2 + 20, r.lab, { size: 12.5, fill: C.hint }));
      r.lines.forEach((ln, k) => out.push(text(R, ry2 + 20 + k * 17, ln, { size: 13.5, weight: 600, anchor: 'end', fill: r.warn ? C.amber : C.text })));
      ry2 += 13 + r.lines.length * 17;
    });
    y += h + 12;
  }
  if (d.steps?.length) {
    const h = d.steps.length * 26 + 14;
    out.push(`<rect x="${P}" y="${y}" width="${CW}" height="${h}" rx="14" fill="${C.card}"/>`);
    d.steps.forEach((st, i) => {
      const cy = y + 20 + i * 26, cx = L + 8;
      if (i < d.steps.length - 1) out.push(`<path d="M${cx} ${cy + 8} V${cy + 18}" stroke="${st.state === 'done' ? C.blue : C.line}" stroke-width="2"/>`);
      if (st.state === 'done') out.push(`<circle cx="${cx}" cy="${cy}" r="8" fill="${C.blue}"/>`, `<path d="M${cx - 3.6} ${cy + 0.2} L${cx - 1} ${cy + 2.8} L${cx + 3.8} ${cy - 2.6}" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`);
      else if (st.state === 'now') out.push(`<circle cx="${cx}" cy="${cy}" r="7" fill="none" stroke="${C.blue}" stroke-width="2"/>`, `<circle cx="${cx}" cy="${cy}" r="3" fill="${C.blue}"/>`);
      else out.push(`<circle cx="${cx}" cy="${cy}" r="4" fill="${C.line}"/>`);
      out.push(text(L + 28, cy + 4.5, fit(st.label, 13.5, st.state === 'now' ? 700 : 400, CW - 60), { size: 13.5, weight: st.state === 'now' ? 700 : 400, fill: st.state === 'next' ? C.hint : C.text }));
    });
    y += h + 12;
  }
  const H = y + 4;
  return svg(H, `<rect width="${W}" height="${Math.ceil(H)}" fill="${C.bg}"/>` + out.join(''));
}

// ---------- the plan for a day or a few days ----------
// { title, sub, days: [{ label, items: [{ time, title, note, kind: 'event' | 'reminder' | 'flight' }] }], empty, more: (n) => "" }
export function agendaSvg(d) {
  const out = [], P = 16, CW = W - 2 * P, L = P + 14, R = W - P - 14, KIND = { event: C.blue, reminder: C.amber, flight: C.green };
  out.push(text(P + 2, 36, fit(d.title, 21, 700, CW - 34), { size: 21, weight: 700 }));
  out.push(`<rect x="${W - P - 21}" y="19" width="19" height="18" rx="4" fill="none" stroke="${C.blue}" stroke-width="1.8"/><path d="M${W - P - 21} 25 H${W - P - 2} M${W - P - 16} 16.5 V21 M${W - P - 7} 16.5 V21" stroke="${C.blue}" stroke-width="1.8" stroke-linecap="round"/>`);
  let y = 50, left = 14; // at most 14 lines in all
  if (d.sub) { out.push(text(P + 2, 57, fit(d.sub, 13.5, 400, CW - 4), { size: 13.5, fill: C.hint })); y = 70; }
  const days = (d.days || []).filter((g) => g.items?.length);
  let hidden = 0;
  for (const g of days) {
    const items = g.items.slice(0, Math.max(0, left)); hidden += g.items.length - items.length; left -= items.length;
    if (!items.length) continue;
    if (g.label) { out.push(text(P + 2, y + 14, fit(g.label, 13, 600, CW), { size: 13, weight: 600, fill: C.blue })); y += 24; }
    const hs = items.map((it) => (it.note ? 46 : 32)), h = hs.reduce((a, b) => a + b, 0) + 10;
    out.push(`<rect x="${P}" y="${y}" width="${CW}" height="${h}" rx="14" fill="${C.card}"/>`);
    let iy = y + 5;
    items.forEach((it, i) => {
      const time = clean(it.time || ''), tx = L + 58;
      out.push(`<rect x="${L + 46}" y="${iy + 7}" width="3" height="${hs[i] - 14}" rx="1.5" fill="${KIND[it.kind] || C.blue}"/>`);
      if (time) out.push(text(L + 38, iy + 21, time, { size: 13.5, weight: 700, anchor: 'end' }));
      else out.push(`<circle cx="${L + 19}" cy="${iy + 16}" r="3" fill="${C.hint}"/>`);
      out.push(text(tx, iy + 21, fit(it.title || '•', 14, 600, R - tx) || '•', { size: 14, weight: 600 }));
      if (it.note) out.push(text(tx, iy + 38, fit(it.note, 12, 400, R - tx), { size: 12, fill: C.hint }));
      iy += hs[i];
    });
    y += h + 12;
  }
  if (!days.length && d.empty) {
    out.push(`<rect x="${P}" y="${y}" width="${CW}" height="52" rx="14" fill="${C.card}"/>`, text(W / 2, y + 31, fit(d.empty, 13.5, 400, CW - 28), { size: 13.5, fill: C.hint, anchor: 'middle' }));
    y += 64;
  }
  if (hidden > 0 && d.more) { out.push(text(P + 2, y + 10, clean(d.more(hidden)), { size: 13, fill: C.hint })); y += 24; }
  const H = y + 4;
  return svg(H, `<rect width="${W}" height="${Math.ceil(H)}" fill="${C.bg}"/>` + out.join(''));
}

// ---------- a section header (My trips, when there is no trip to show) ----------
export function bannerSvg(d) {
  const H = 112;
  const defs = '<defs><linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d2240"/><stop offset="1" stop-color="#1d4a7a"/></linearGradient>'
    + '<linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f5c563"/><stop offset="1" stop-color="#ffe2a0"/></linearGradient></defs>';
  return svg(H, `<rect width="${W}" height="${H}" fill="url(#sky)"/><circle cx="352" cy="-20" r="110" fill="#ffffff" opacity="0.04"/>`
    + `<path d="M262 86 C 296 48, 330 36, 366 42" fill="none" stroke="url(#gold)" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="0.5 7"/><path d="${PLANE}" transform="translate(366 42) rotate(10) scale(1.4)" fill="#ffffff"/><circle cx="262" cy="86" r="3.5" fill="#f5c563"/>`
    + text(22, 52, fit(d.title, 24, 700, 220), { size: 24, weight: 700 }) + text(22, 76, fit(d.sub || '', 13.5, 400, 232), { size: 13.5, fill: '#b8c8da' }), defs);
}
