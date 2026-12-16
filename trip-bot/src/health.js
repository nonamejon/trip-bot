// The bot checks itself once a day (and right after it is first deployed), on the things that have broken before:
//   flights  real Aviasales fares for Tashkent–Istanbul (exact dates) and Tashkent–Guangzhou (flexible), built into options
//   archive  a 2.5 MB test file written to the database in pieces, read back, compared and deleted
//   pictures the flight-options picture is drawn (the drawing library and fonts load in this runtime)
//   gemini   one short call
// A failure alerts the maintainer (reportError), so a dead token or a full database is noticed before a user hits it.
// The result is kept in the events table (action "health") and in the Worker's log; /health runs it on demand.

import { run, one, logEvent, localISODate, addDaysISO, dshort, HOUR } from './util.js';
import { fetchFares, buildOptions } from './aviasales.js';
import { bookingComUrl } from './search.js';
import { ensureArchive, fileBytes } from './archive.js';
import { gemini } from './gemini.js';
import { O } from './i18n.js';
import { optionsSvg } from './draw.js';

async function flights(env, f) {
  const fares = await fetchFares(env, f);
  const res = buildOptions(env, f, fares, { L: O.uz, lang: 'uz', dshort });
  return {
    fares: fares.length, note: res.note || null,
    options: res.offers.map((o) => `${o.airline} | ${o.outbound} | back ${o.return || '-'} | ${o.total_price} ${o.currency || ''} | stay ${o.checkin}→${o.checkout}${o.stay_assumed ? ' (1 night assumed)' : ''} | ${o.flight_link}`),
    hotels: res.offers[0] ? bookingComUrl({ ...f, destination_en: f.destination_en }, { date_out: res.offers[0].checkin, date_back: res.offers[0].checkout }, { stars: 4 }) : null,
  };
}

async function archive(env) {
  await ensureArchive(env);
  const bytes = new Uint8Array(2500000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 255;
  for (let i = 0, seq = 0; i < bytes.length; i += 1000000, seq++) await run(env, 'INSERT OR REPLACE INTO inbox_files (inbox_id, seq, data) VALUES (?, ?, ?)', -1, seq, bytes.slice(i, i + 1000000));
  const back = await fileBytes(env, -1);
  await run(env, 'DELETE FROM inbox_files WHERE inbox_id = ?', -1);
  if (!back || back.length !== bytes.length || !back.every((x, i) => x === bytes[i])) throw new Error(`the test file came back different (${back?.length ?? 0} of ${bytes.length} bytes)`);
  const n = await one(env, 'SELECT (SELECT COUNT(*) FROM inbox) messages, (SELECT COUNT(*) FROM inbox WHERE saved = 1) files, (SELECT COALESCE(SUM(size), 0) FROM inbox WHERE saved = 1) bytes');
  return `ok: 2.5 MB written, read back identical; archive holds ${n.messages} messages, ${n.files} files, ${Math.round(n.bytes / 1024)} KB`;
}

// Runs every check. Returns { ok, lines: [...], problems: [...] }.
export async function healthCheck(env) {
  const today = localISODate(env), out = { ok: true, checks: {}, problems: [] };
  const check = async (name, fn) => {
    const t0 = Date.now();
    try { out.checks[name] = { ms: Date.now() - t0, result: await fn() }; out.checks[name].ms = Date.now() - t0; }
    catch (e) { out.ok = false; out.checks[name] = { ms: Date.now() - t0, error: String(e?.message || e).slice(0, 300) }; out.problems.push(`${name}: ${out.checks[name].error}`); }
  };
  if (env.TRAVELPAYOUTS_TOKEN) {
    await check('flights Tashkent–Istanbul', async () => {
      const r = await flights(env, { origin_iata: 'TAS', destination_iata: 'IST', destination_en: 'Istanbul', date_from: addDaysISO(today, 14), date_to: addDaysISO(today, 18), travelers: 1 });
      if (!r.options.length) throw new Error('Aviasales returned no flights for Tashkent–Istanbul in two weeks: check TRAVELPAYOUTS_TOKEN');
      return r;
    });
    await check('flights Tashkent–Guangzhou (flexible)', () => flights(env, { origin_iata: 'TAS', destination_iata: 'CAN', destination_en: 'Guangzhou', window_from: addDaysISO(today, 20), window_to: addDaysISO(today, 34), date_flex: 'flex', one_way: true, travelers: 2 }));
  }
  await check('archive', () => archive(env));
  if (env.PICTURES !== 'off') await check('pictures', async () => { // the drawing library and fonts load and draw in this runtime
    const png = await (env.toPng || (await import('./png.js')).toPng)(optionsSvg({ title: 'Toshkent → Istanbul', sub: 'self-check', tag: 'tavsiya',
      options: [{ n: 1, name: 'Uzbekistan Airways', code: 'HY 271', price: '300 $', dep: '07:40', arr: '10:00', dur: '5 soat 20 daq', stops: 'toʻgʻri reys', direct: true, date: '1-mart', best: true }] }));
    if (!(png?.length > 5000) || png[1] !== 80) throw new Error('the options picture did not come out as a PNG');
    return `ok: ${Math.round(png.length / 1024)} KB`;
  });
  await check('gemini', async () => {
    const r = await gemini(env, { prompt: 'Reply with the single word: ok', thinking: 'low', timeoutMs: 20000 });
    if (!/ok/i.test(r)) throw new Error('unexpected reply: ' + r.slice(0, 80));
    return 'ok';
  });
  return out;
}

// Cron: once a day at 06:00 local time, once right after each new version is deployed, and whenever no check has
// run for over a day. SELF_CHECK = "off" in wrangler.toml turns it off.
export async function dailyHealth(env, reportError) {
  if (env.SELF_CHECK === 'off') return;
  const now = Date.now(), hour = new Date(now + (Number(env.TZ_OFFSET_MIN) || 0) * 60e3).getUTCHours();
  const ver = String(env.CF_VERSION_METADATA?.id || '').slice(0, 36);
  const last = await one(env, `SELECT ts, detail FROM events WHERE action = 'health' ORDER BY id DESC LIMIT 1`);
  const due = !last || now - last.ts > 26 * HOUR || (hour === 6 && now - last.ts > 2 * HOUR) || (ver && !String(last.detail || '').includes(ver));
  if (!due) return;
  await logEvent(env, 'cron', 'health', null, `started ${ver}`); // marks it first, so overlapping cron runs check once
  const r = { version: ver || null, ...(await healthCheck(env)) };
  await logEvent(env, 'cron', 'health', null, JSON.stringify(r).slice(0, 6000));
  console.log('health ' + JSON.stringify(r));
  if (!r.ok) await reportError(env, new Error('daily self-check failed: ' + r.problems.join('; ')), 'health');
}
