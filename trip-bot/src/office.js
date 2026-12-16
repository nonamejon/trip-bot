// Text from files Gemini cannot open itself: Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and plain text files.
// Office files are zip archives of XML; the Workers runtime can inflate them (DecompressionStream), so nothing is
// installed. The text goes to Gemini as a text/plain attachment, like any other file he sends.
// A filled or highlighted cell is written as {marked:COLOR}, so a calendar with coloured days can still be read.

const MAX_ENTRY = 24 * 1024 * 1024; // one unpacked part of the archive
const MAX_STRINGS = 60000; // shared strings of a workbook that are read (a sheet's first rows use the first ones)
const MAX_TEXT = 300000; // characters passed on

const MIME_KIND = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-excel.sheet.macroenabled.12': 'xlsx',
  'application/vnd.ms-word.document.macroenabled.12': 'docx',
  'application/json': 'text', 'application/xml': 'text', 'application/rtf': 'rtf', 'text/rtf': 'rtf',
};
const EXT_KIND = { docx: 'docx', docm: 'docx', xlsx: 'xlsx', xlsm: 'xlsx', pptx: 'pptx', txt: 'text', csv: 'text', tsv: 'text', md: 'text', json: 'text', xml: 'text', html: 'text', htm: 'text', ics: 'text', rtf: 'rtf' };

// 'docx' | 'xlsx' | 'pptx' | 'text' | 'rtf' | null (a format this file cannot read)
export function officeKind(mime, fileName) {
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  if (EXT_KIND[ext]) return EXT_KIND[ext];
  const m = String(mime || '').toLowerCase();
  if (MIME_KIND[m]) return MIME_KIND[m];
  return m.startsWith('text/') ? 'text' : null;
}

export async function officeText(bytes, kind) {
  let text;
  if (kind === 'text') text = decode(bytes.subarray(0, 4 * MAX_TEXT)); // only what can be passed on is decoded
  else if (kind === 'rtf') text = rtfText(decode(bytes.subarray(0, 20 * MAX_TEXT)));
  else {
    const zip = readZip(bytes);
    if (kind === 'docx') text = await docxText(zip);
    else if (kind === 'xlsx') text = await xlsxText(zip);
    else if (kind === 'pptx') text = await pptxText(zip);
    else throw new Error('unknown office kind ' + kind);
    if (text.includes('{marked')) text = '(In this text, {marked:COLOR} before a cell or words means they are filled or highlighted in that colour in the file.)\n' + text;
  }
  // Cut first, then tidy line by line (a regex over the whole text is slow on long runs of spaces).
  return text.slice(0, 2 * MAX_TEXT).split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
}

// ---------- text files ----------
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
  try { return new TextDecoder('windows-1251').decode(bytes); } catch { /* this runtime has no Cyrillic code page */ }
  return new TextDecoder('utf-8').decode(bytes);
}

// RTF: drop the control words and groups that carry no text, decode \'hh (Windows-1251 by default) and \uN.
function rtfText(src) {
  let s = src.replace(/\{\\\*[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '').replace(/\{\\(fonttbl|colortbl|stylesheet|info|pict)[^{}]*(\{[^{}]*(\{[^{}]*\}[^{}]*)*\}[^{}]*)*\}/g, '');
  s = s.replace(/\\u(-?\d+)\??(\\'[0-9a-f]{2})?/gi, (_, n) => String.fromCharCode((+n + 65536) % 65536));
  s = s.replace(/((?:\\'[0-9a-f]{2})+)/gi, (m) => {
    const b = Uint8Array.from(m.match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16)));
    try { return new TextDecoder('windows-1251').decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
  });
  return s.replace(/\\(par|line|row)\b ?/g, '\n').replace(/\\(tab|cell)\b ?/g, '\t').replace(/\\[a-z]+-?\d* ?/gi, '').replace(/\\([{}\\])/g, '$1').replace(/[{}]/g, '');
}

// ---------- zip ----------
// Returns { names, read(name) -> Promise<Uint8Array | null> }.
function readZip(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip archive');
  const count = dv.getUint16(end + 10, true);
  let at = dv.getUint32(end + 16, true);
  const entries = new Map();
  for (let n = 0; n < count && at + 46 <= b.length && dv.getUint32(at, true) === 0x02014b50; n++) {
    const method = dv.getUint16(at + 10, true), csize = dv.getUint32(at + 20, true), usize = dv.getUint32(at + 24, true);
    const nl = dv.getUint16(at + 28, true), el = dv.getUint16(at + 30, true), cl = dv.getUint16(at + 32, true), local = dv.getUint32(at + 42, true);
    entries.set(new TextDecoder().decode(b.subarray(at + 46, at + 46 + nl)), { method, csize, usize, local });
    at += 46 + nl + el + cl;
  }
  return {
    names: [...entries.keys()],
    async read(name) {
      const e = entries.get(name);
      if (!e || e.usize > MAX_ENTRY) return null;
      const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
      const data = b.subarray(start, start + e.csize);
      if (e.method === 0) return data;
      if (e.method !== 8) return null;
      // Unpacked in pieces and stopped at the limit: the size in the header cannot be trusted.
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const chunks = [];
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > MAX_ENTRY) { await reader.cancel().catch(() => {}); return null; }
        chunks.push(value);
      }
      const out = new Uint8Array(n);
      let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
      return out;
    },
  };
}
const xmlOf = async (zip, name) => { const d = await zip.read(name); return d ? new TextDecoder().decode(d) : ''; };
const unesc = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const strip = (xml) => unesc(xml.replace(/<[^>]+>/g, ''));
const attr = (tag, name) => (tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)) || [])[1];
const byNumber = (a, b) => (+a.match(/(\d+)\.xml$/)[1]) - (+b.match(/(\d+)\.xml$/)[1]);
const plainFill = (c) => !c || /^(auto|ffffff|ffffffff|00000000)$/i.test(c);

// ---------- Word ----------
async function docxText(zip) {
  const parts = ['word/document.xml', ...zip.names.filter((n) => /^word\/(footnotes|endnotes)\.xml$/.test(n))];
  const out = [];
  for (const p of parts) {
    const xml = (await xmlOf(zip, p))
      .replace(/<w:shd\b[^>]*\bw:fill="([0-9A-Fa-f]{6}|auto)"[^>]*\/>/g, (m, c) => (plainFill(c) ? '' : `{marked:${c.toUpperCase()}} `))
      .replace(/<w:highlight\b[^>]*\bw:val="(\w+)"[^>]*\/>/g, (m, c) => (c === 'none' ? '' : `{marked:${c}} `))
      .replace(/<w:tab\/>/g, '\t').replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>\s*<\/w:tc>/g, ' | ').replace(/<\/w:tr>/g, '\n').replace(/<\/w:p>/g, '\n');
    out.push(strip(xml).replace(/(\{marked:[^}]+\} )+(?=\{marked:)/g, ''));
  }
  return out.join('\n');
}

// ---------- PowerPoint ----------
async function pptxText(zip) {
  const slides = zip.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNumber);
  const out = [];
  for (let i = 0; i < slides.length; i++) {
    const xml = (await xmlOf(zip, slides[i])).replace(/<\/a:p>/g, '\n').replace(/<a:br\b[^>]*\/>/g, '\n').replace(/<\/a:tc>/g, ' | ').replace(/<\/a:tr>/g, '\n');
    out.push(`--- Slide ${i + 1} ---\n${strip(xml).trim()}`);
  }
  return out.join('\n\n');
}

// ---------- Excel ----------
const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const isDateFormat = (code) => /[dmyhs]/i.test(String(code).replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '')) && !/^general$/i.test(code);
const pad = (n) => String(n).padStart(2, '0');
// Excel serial number -> "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (or "HH:MM" for a time of day alone)
function serialDate(v, date1904) {
  const days = Math.floor(v), frac = v - days;
  const mins = Math.round(frac * 1440);
  const hm = `${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`;
  if (days === 0) return hm;
  const d = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + days * 86400e3);
  const iso = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return mins ? `${iso} ${hm}` : iso;
}

async function xlsxText(zip) {
  const wb = await xmlOf(zip, 'xl/workbook.xml');
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
  const sheetNames = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => unesc(attr(m[0], 'name') || ''));
  const shared = [];
  { // one string at a time, up to a limit: a big export can hold hundreds of thousands
    const sx = await xmlOf(zip, 'xl/sharedStrings.xml'), re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    for (let m; shared.length < MAX_STRINGS && (m = re.exec(sx));) {
      shared.push([...m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1])).join(''));
    }
  }
  // styles: which cell formats are dates, and which are filled with a colour
  const st = await xmlOf(zip, 'xl/styles.xml');
  const custom = new Map([...st.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [+attr(m[0], 'numFmtId'), unesc(attr(m[0], 'formatCode') || '')]));
  const fills = [...((st.match(/<fills\b[\s\S]*?<\/fills>/) || [''])[0]).matchAll(/<fill>([\s\S]*?)<\/fill>|<fill\/>/g)].map((m) => {
    const f = m[1] || '';
    if (!/patternType="solid"/.test(f)) return null;
    const fg = (f.match(/<fgColor\b[^>]*>/) || [''])[0];
    const rgb = attr(fg, 'rgb');
    if (rgb) return plainFill(rgb) ? null : rgb.slice(-6).toUpperCase();
    return fg ? 'colour' : null; // a theme or indexed colour
  });
  const xfs = [...((st.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/) || [''])[0]).matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = +attr(m[0], 'numFmtId') || 0;
    return { date: BUILTIN_DATE.has(id) || (custom.has(id) && isDateFormat(custom.get(id))), fill: fills[+attr(m[0], 'fillId') || 0] || null };
  });

  const sheets = zip.names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort(byNumber);
  const out = [];
  for (let i = 0; i < sheets.length; i++) {
    const xml = await xmlOf(zip, sheets[i]);
    const rows = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = c[1], body = c[2] || '', type = attr(a, 't'), xf = xfs[+attr(a, 's') || 0] || {};
        const raw = (body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1];
        let v = '';
        if (type === 's') v = shared[+raw] ?? '';
        else if (type === 'inlineStr') v = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1])).join('');
        else if (type === 'b') v = raw === '1' ? 'TRUE' : 'FALSE';
        else if (raw != null) {
          v = unesc(raw);
          if (xf.date && type !== 'str' && type !== 'e' && /^-?\d+(\.\d+)?$/.test(v) && +v >= 0 && +v < 2958466) v = serialDate(+v, date1904);
          else if (/^-?\d+\.\d{6,}$/.test(v)) v = String(Math.round(+v * 1e6) / 1e6);
        }
        v = String(v).replace(/\s*\n\s*/g, ' / ').trim();
        if (v) cells.push(`${attr(a, 'r') || ''}: ${xf.fill ? `{marked:${xf.fill}} ` : ''}${v}`);
      }
      if (cells.length) rows.push(cells.join(' | '));
      if (rows.length >= 5000) break;
    }
    if (rows.length) out.push(`--- Sheet "${sheetNames[i] || i + 1}" ---\n${rows.join('\n')}`);
  }
  return out.join('\n\n');
}
