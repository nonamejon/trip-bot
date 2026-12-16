# Trip bot: context for Claude Code

Read `CHAT_LOG.md` for the full history. This file says what exists now and what to do next.

## What this is

A private Telegram assistant in Uzbek or Russian. Roles: `OWNER_ID` is the maintainer (uses the assistant, gets error alerts, has the maintenance commands); `ADMIN_ID` lists the people who use the assistant (Azizbek at handover), with no alerts or maintenance commands. Each person has their own trips, calendar, reminders and chat (`util.userIds`). New people: when someone not on the list writes, the owner gets "👤 New person… ✅ Give access"; tapping it adds them to the `members` table (no redeploy) and sends them the language picker. `/invite @username` (owner) pre-approves a username: their first message gives access automatically (`invites` table). `/users` (owner) lists everyone, pending invites, and removes approved members. @quvonchbekruzimurodov joined via invite (member 569063107). Two sections, on a keyboard at the bottom of the chat:

| Section | Main features |
| --- | --- |
| ✈️ Mening safarlarim (My trips) | Flight and hotel search (or a travel agent), routes, bookings, documents |
| 🗂 Shaxsiy kotib (Personal secretary) | Calendar, reminders, translations, letters |

- **Search mode (live now, `AGENT_MODE = "search"`):** no travel agent. After he approves, a cron job (`search_offers`, `src/search.js`) asks Gemini with Google Search for 3 real options (flights with numbers and times, baggage, approximate price, terms, a hotel, booking URLs); the text goes through the normal `parseOffers` and comparison. Every option links to an **Aviasales** search for its exact route, dates and passengers (`src/aviasales.js`; needs the IATA codes `parseRequest` now returns) and a Booking.com search. **Live: the `TRAVELPAYOUTS_TOKEN` secret is set**, so the options are built from real Aviasales fares (Travelpayouts Data API `prices_for_dates`, the Aviasales cache of recent searches; exact dates, else the closest dates within ±3 days in that month; flexible dates: month search + window filter) and each fare's own Aviasales link is used. `TRAVELPAYOUTS_MARKER = "800005"` (the user's Partner ID) is on every Aviasales link for commission. Option prices show the split "total (✈️ flight + 🏨 hotel/night)"; the flight part matches the Aviasales link; when the search gives only the parts, the total is computed (flight + hotel × nights). Airline and hotel links are shown only when they point to a specific page (`deepLink`); bare home pages are dropped. The search also returns IATA codes, which fill in a missing `destination_iata`. Without the token, prices are estimates from web search (the card says which). He picks one, books through the links, then taps "✅ Bron qildim" (the card says the time came from the search, with a button to change it) or sends the ticket (router intent `trip_docs`): `parseTicket` reads the real flights and the reminders use them. A ticket for a trip the bot doesn't know creates a booked trip from it. "Other options" and new wishes ("arzonroq") re-run the search. A search takes 30-60 s (cron allows 15 min); a failed search is retried once, then he gets a retry button. The agent modes (`group`, `mock`) still work, so a hybrid (search + agent books) can be added later.
- **Trips (agent modes):** he messages or voice-notes a trip request; Gemini extracts the details and shows an approval card. Once he approves, the bot sends the request to his travel agent, parses the agent's options and shows a comparison with buttons. He picks one, the agent books it and uploads documents, and the bot sends the files, a calendar file and flight reminders. Each trip has a card (booking, documents, calendar file, write to the agent, add a missing flight time, cancel).
- **Secretary:** free messages or voice notes like "ertaga 15:00 da Hilton'da uchrashuv", "har kuni 8 da dori ichishni eslat", "rus tiliga tarjima qil: …", "elchixonaga xat yoz". Calendar events get a heads-up (default 30 min) and an overlap warning; a subscription link (`/cal/<token>.ics`) puts events and trips in his phone's calendar. Reminders can repeat (daily, weekdays, weekly, monthly) and be snoozed. Translation works on text, voice, photos and PDFs, one-off or in a translate mode. Letters can be revised or translated. A morning brief at `BRIEF_HOUR` lists the day.
- **Trip request intake:** from the first message the bot shows the request card with ❓ for missing items and asks for all of them in one message; the questions come from code, not from Gemini. Only "where" and "roughly when" (exact dates or `date_flex`) block a request (`hardMissing`); travelers and a missing return date are asked as optional (`softMissing`) and the approve button is shown anyway. Approximate dates are never turned into exact ones. A country ("Xitoy") is not a destination for flights: `parseRequest` marks `destination_kind: country` with `city_options` (name + IATA), and the card asks "qaysi shaharga" with a 📍 button per city (`dc:` callback sets the city and its IATA code). "Reyslar roʻyxatini ber" / "qidir" on a complete request (`wants_search`) starts the search without showing the card again. Baggage is never asked: if he mentions it, it is passed on; otherwise the agent is asked to state each fare's allowance, which the options show. Gemini only extracts, with the recent conversation as context; impossible values (travelers outside 1-20, non-ISO dates, return before departure) are dropped. Voice notes are not echoed back. One-way trips (`one_way`) need no return date; approximate dates keep a `date_flex` note ("noyabr oʻrtalari, eng arzon kun") that the card and the agent see.
- **After the flight:** the agenda and morning brief show booked trips only on the flight day and the return day (no line for every day of the stay). "Allaqachon uchib keldim / eslatmang" (router intent `trip_finish`) or the card's "✅ Safar yakunlandi" closes the trip as done (reminders removed), never a cancellation. Unbooked requests whose dates passed and that nobody touched for a day are closed quietly (`expired`). Booked trips without a return date close 2 days after the flight.
- **Never silent:** an unexpected error sends him an apology at once (index.js `apologize`); a message whose handling was cut off (time limit) is found by the cron watchdog (`updates.done_at` still empty after 2 min) which apologizes once and alerts the maintainer. Cloudflare Workers Logs are on (`[observability]`).
- **Races and double sends:** every cron send is claimed first with a conditional UPDATE (`util.claim`: reminders, event heads-ups, morning brief, flight reminders, jobs), so overlapping cron runs send once; a claim is released if Telegram fails for a passing reason (`sendOrRelease`). Trip status changes are atomic (`setStatus` only updates if the status is still the one read; otherwise `StaleTrip`, dropped silently): double taps do nothing twice, and a search that finishes after he cancelled, booked or searched again is dropped (`handleAgentText` also checks `sent_at`). Option buttons carry the list version (`ch:<id>:<i>:<ver>`). Cron order: secretary, trip checks, then searches.
- **Flights come only from real data (since 2026-11-16):** with `TRAVELPAYOUTS_TOKEN` (live) and a destination IATA code, `aviasales.buildOptions` builds the options in code from the Aviasales fares: airline, flight number, date, time, time in the air, stops, price (× travelers). Nothing is guessed: no baggage or refund terms (they differ per fare; the card says to check them on Aviasales). Up to 3 options, one per outbound flight: the cheapest, the fewest stops, the next cheapest; the recommendation follows his wishes (direct, time of day). Exact dates: his dates first; fewer than 3 flights on them: flights up to 2 days off are added (closest first), each date that differs marked "(-1)" / "(+2)", and the note says so. Nothing on Aviasales at all: a plain "not found" with a live-search link and "change dates" (trip back to draft), never invented flights. Hotels (since 2026-12-12): no hotel names from Gemini (they were not always listed on Booking.com under that name, so the search found nothing); instead Booking.com's own search for his city (or `area_en`) and stay dates, one link per star level (5★, 4★, 3★, all; `nflt=oos=1;class=N`, sorted by guest rating), only properties with rooms for those dates (`oos=1`), checked in a real browser. Never a search by one hotel's name: Booking.com then jumps straight to that hotel's page, even when it is sold out ("Not available on our site for your dates", 2026-12-12). Stay dates: check-in on the arrival day (a landing before 08:00 books the night before), check-out on the return day; without a return date one night is shown and the card says so (`stay_assumed`). The arrival uses the destination's UTC offset from the return fare, else a time-zone table of common destinations (`CITY_TZ` in aviasales.js), else Tashkent time. Unknown airline codes show only the flight number (`AIRLINES` table). Gemini writing the options (`searchPrompt` + `parseOffers`) is now only the fallback when there is no token or no IATA code.
- **Maintainer check:** `GET /check/search?key=<WEBHOOK_SECRET>&to=SHA&date_from=2026-11-20[&date_to=...][&travelers=2][&window_from=...&window_to=...][&lang=ru]` returns the options the bot would build from the live Aviasales data (read-only). Use it with a preview version (`npx wrangler versions upload` prints a preview URL) before deploying a search change.
- **Links:** only links that always open: the Aviasales fare (from the API) or an Aviasales search, and a Booking.com search for the city or area (with dates when known, available properties only). Airline and hotel page URLs written by Gemini are not shown (they were often made up and gave 404).
- **One request at a time:** a new trip request cancels his older ones that are not chosen or booked (event `superseded`), so a late search for an old request cannot appear under the new one. The router treats a different destination or dates (even a nearby city or the same country) as a new request (`trip`), and `trip_note` only as a wish about the current options.
- **Lost searches:** if a search ends with no results and no message (its cron run was cut off), the cron watchdog sends the apology with a retry button after 6 minutes (`sla_reminded` marks it in search mode). Search timeout 120 s.
- **Cron must await its work:** `scheduled()` awaits everything (the runtime waits up to 15 minutes for the returned promise). Before, the work was handed only to `ctx.waitUntil()`, which the docs do not guarantee for long jobs (a search suspected lost on 2026-11-16 had in fact finished late). Workers Logs can be queried with the deploy token: `POST /accounts/$CLOUDFLARE_ACCOUNT_ID/workers/observability/telemetry/query`.
- **Time zones and return reminders:** `parseOffers` and `parseTicket` return the IANA time zone of each departure airport (`out_tz`, `return_tz`, `departure_tz`) and the return departure (`return_datetime`); `util.zonedToUtc` converts. Reminders are sent for the return flight too (`checkin_back`, `leave_back`), only when its time zone is known; reminder texts show the local departure time.
- **Calendar picture (since 2026-12-16):** a photo, screenshot or PDF of his calendar with marked days ("Germaniya avgustda, Yaponiya iyunda"), or a message listing several dates, is router intent `events_many`; `readCalendar` (gemini.js) lists each marked day or range (a range is one item with `end_date`), titles only from what is written (else "📌 Belgilangan kun", never guessed). He sees the list and taps "✅ Qoʻshish (N)" (`ci:<events id>`; the list waits in `events` as `cal_import_read`, claimed so a double tap adds once). A range is one all-day event with `end_at` = its last day (agenda, year view and the phone feed show it once as a range). Tested on a real 2027 calendar image: all 6 marks right; a blurry photo gave unnamed days and a note, nothing invented.
- **What people send:** every photo, voice note and file is recorded (`events` action `file_in` with its Telegram `file_id`); the maintainer sees them with `/files` and `/file_<n>`, and any chat with `/chat <id>`. Before 2026-12-16 only "[photo]" and the caption were kept, not the picture.
- **Whole year:** "🗓 Yil" (`ag:y`) or asking for the full/yearly calendar shows up to a year in one message: repeating reminders listed once at the top, then each month with its days (agenda over more than 14 days). The router clamps agenda ranges to a year.
- **Calendar link:** "🔄 Yangi havola" under the link message raises `prefs.cal_ver`, which changes the token so the old link stops working.
- **Which city:** a country request shows the 4 most popular cities (two buttons per row) and "✏️ Boshqa shahar" (`dco:`), which asks him to type any city (`cityHint`); typed cities work (Chengdu, Harbin, Yiwu). A place that is not real ("Idin") is flagged by `parseRequest` (`destination_unknown`) and asked about («Idin» degan shaharni topa olmadim); a misspelt real one ("guanjov") is resolved. A greeting or nonsense while "where" or "when" is still missing gets "did not understand" plus the question and buttons again (`reaskPending`), never the off-topic text and never taken as a city.
- **Tickets:** a ticket goes to the open trip whose dates (±3 days) or destination match; one that matches none becomes its own booked trip. Round-trip legs split at the longest gap. A flight time typed with 🕒 on a not-yet-booked trip books it. `done_at` is recomputed whenever the flight or return date changes.
- **Gemini "User location is not supported":** a cron run can land on a Cloudflare machine in a region Gemini refuses (placement hints do not apply to cron). Treated as a passing glitch; the search retries (up to 3 more times, each a new cron run elsewhere).
- **Errors:** alerts go to `OWNER_ID` (the maintainer; `ALERT_ID` can override), never to the admins (users). Passing glitches (D1 network blips, Gemini busy or slow) are only logged as `error_transient`; 3+ within 15 min give one warning per hour. Other errors alert at once.
- **Memory:** both sides of the owner's chat are kept in `chat_log` (30 days; never the `/passport` text). The last 20 lines of the past 24 h go to `routeMessage` and `parseRequest`. Read `chat_log` (via the connector) to see what the bot actually said.
- **Tone:** the main user is a top executive. Every fixed text is courteous ("siz"/"вы", "kechirasiz" where it fits; tone overrides at the end of `i18n.js`), and Gemini is told to be warm and respectful, never curt or preachy. Prompts use each person's own Telegram first name (greetings, letter signatures), never a hardcoded "Azizbek". Unset flight/hotel wishes read "belgilanmagan" / "не указан".
- **Scope:** greetings and questions that help with trips or his work (visas, weather, time zones, currency, packing, etiquette) get a short answer (≤3 sentences) written inside the router call, so no extra Gemini call. Unrelated questions (recipes, jokes, homework, code, trivia) are intent `off_topic` and get a fixed polite text (`O.*.offTopic`), with no Gemini writing.
- **Routing:** every free message goes through `routeMessage` (Gemini, low thinking) which picks the intent; buttons can set a "mode" (prefs.mode: translate, letter, revise, agent, flight_time, clarify) so the next message is used for that.

The person now working on it wants it cheap and minimal:
- No VPS.
- One Cloudflare Worker, D1, and Gemini 3.8 Flash on a billed key.
- The real thing, not mock-ups or simulators.

They prefer short, direct answers.

## Layout

```
trip-bot/                 the bot (deploy this)
  src/index.js            webhook (/telegram), /setup, cron entry
  src/flow.js             state machine, owner messages, buttons, agent handling, cron checks, admin commands
  src/gemini.js           Gemini calls with JSON schemas: parseRequest, parseOffers, transcribe
  src/agent.js            agent channel: real Telegram group or mock
  src/mock.js             mock travel agent (Gemini writes offers as free text; cron delivers after a delay)
  src/telegram.js         Bot API client
  src/util.js             D1 helpers, time (TZ offset), HTML escaping, AES-GCM passport encryption
  src/files.js            .ics calendar file, tiny PDF generator for the mock tickets
  src/i18n.js             every user-facing string, Uzbek and Russian (owner: O[lang]; agent: A[AGENT_LANG])
  src/secretary.js        calendar, reminders, translation, letters, morning brief, calendar feed
  src/search.js           search mode: Gemini + Google Search for flights and hotels, Booking.com links
  src/aviasales.js        Aviasales search links; real fares from the Travelpayouts API when TRAVELPAYOUTS_TOKEN is set
  schema.sql              D1 schema (already applied to the live database)
  test/run.mjs            end-to-end test (npm test): fake Telegram and Gemini, better-sqlite3 as D1, fake clock
  test/live.mjs           live test (npm run test:live): real Gemini, fake Telegram; writes a transcript report
  test/eval.mjs           regression set against the real Gemini (npm run eval)
  test/telegram-rules.mjs what real Telegram would reject (HTML, lengths, button data); used by both tests
  wrangler.toml           config: D1 id, roles (OWNER_ID, ADMIN_ID), AGENT_MODE, timings, Aviasales marker
  README.md               setup and admin commands
simulator/                the HTML simulator built by mistake; keep only as a reference
original-docs/            first-day Uzbek spec, Telegram screen designs, slides (old stack, outdated)
```

## Trip states

```
collecting -> draft -> sent -> offers -> chosen -> booked -> done
                  (approve)  (agent)  (choose)  (docs)
any open state -> cancelled
```

- The bot asks the agent once for missing price, flight times or cancellation terms (`clarify_asked`) before showing the options.
- The cron runs every minute. Trip checks:
  - runs mock-agent jobs;
  - nudges an unapproved draft or unchosen offers after `NUDGE_MIN`;
  - reminds a late agent after `AGENT_SLA_MIN`;
  - sends flight reminders 24 hours and 3 hours before departure;
  - marks the trip done the day after `date_to`.
  Secretary checks: event heads-ups, due reminders (repeating ones move to the next date), the morning brief.

## Cloudflare state (live, in the user's account)

- 2026-11-16: all test data was deleted (trips, jobs, reminders, documents, events, updates, chat_log); kept prefs (languages) and members. Trip numbers restart at T-0001. D1 Time Travel can restore to 2026-11-16T07:32Z if ever needed. Azizbek (116590869) had not used the bot yet.

- D1 `trip-bot`, id `a6b9448f-7127-4913-9ea5-bc786dddc799`, region EEUR. The live schema matches `schema.sql` (later tables and columns were added through the connector with `CREATE TABLE` / `ALTER TABLE ADD COLUMN`; do the same for future changes).
- Worker `trip-bot` deployed at https://trip-bot.zsayidfozil.workers.dev; secrets set; webhook set (bot `@trip_t_est_bot`). The deploy API token has no D1 permission; query D1 through the Cloudflare connector.

## How to work on it (everything below is already set up and live)

1. `cd trip-bot && npm install`. Deploy with `npx wrangler deploy` (needs `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` in the environment). Secrets already set on the Worker: `TELEGRAM_TOKEN`, `GEMINI_API_KEY`, `WEBHOOK_SECRET`, `PASSPORT_KEY`, `TRAVELPAYOUTS_TOKEN`. Never commit them.
2. `GEMINI_MODEL` is `gemini-3.8-flash`, always (user's choice; no cheaper fallback).
3. Before deploying a change: `npm test` (must pass), and `npm run eval` when a Gemini prompt changed (keep ≥95%).
4. Database changes: add them to `schema.sql` and apply the same `CREATE TABLE` / `ALTER TABLE ADD COLUMN` to the live D1 through the Cloudflare connector.
5. `/setup?key=<WEBHOOK_SECRET>` resets the webhook and the default command menus (only needed for a new bot token).
6. Roles: `OWNER_ID` is `5503792899` (the maintainer: alerts and maintenance commands). `ADMIN_ID` = `606554606,116590869` (users; `116590869` is Azizbek, added 2026-11-05). More people: `/invite @username` or the "Give access" button.
7. Debugging: read `chat_log` and `events` in D1 (via the connector) to see exactly what a user sent and what the bot answered; Cloudflare Workers Logs are on. Maintenance commands: `/invite @username`, `/users`, `/files`, `/file_<n>`, `/chat <id>`, `/alltrips`, `/trip T-0001`, `/log 30`, `/jobs`, `/now`, `/fire T-0001`, `/setstatus T-0001 <status>`.

## Testing

- `npm test`: 201 checks over every flow (including races, stale buttons, overlapping cron runs); every message is validated against Telegram's rules (`test/telegram-rules.mjs`).
- `npm run eval`: 64 real messages (many from actual use) against the real Gemini; must stay at 95%+ before deploying a prompt change. Last run: 61/61 before the year case was added (it routes correctly), slowest call 8 s (`parseRequest` now uses low thinking: it was 17-35 s and sometimes timed out).
- `SCENARIO=search npm run test:live -- <voice-dir> <report.md>`: real searches (Istanbul by voice, Guangzhou with flexible dates); last run: both found real options in ~40 s and completed.
- `npm run test:live -- <voice-dir> <report.md>`: real Gemini 3.8 Flash on a full day of use (voice notes, PDF, Uzbek and Russian). Last run: all steps worked, slowest 19.7 s, no rule violations.
- Timing: Gemini 3.8 Flash takes 3-25 s per call (letters and the mock agent's offers are the slow ones). The webhook works up to 25 s before answering Telegram, then up to ~30 s more in `waitUntil`; Gemini calls time out at 25 s (router, parsing), 40 s (letters, translation, agent options) or 45 s (mock agent, cron); they retry once only on a quick 429/5xx.

## Untested against the real services

- **Telegram rendering on a real phone.** Messages are validated against the API rules, but nobody has looked at them in the app yet.
- **Telegram uploads.** Multipart uploads (`tgUpload`) and an inline keyboard sent as a JSON string in FormData.
- **Large media.** Voice notes and PDFs are base64-encoded inside the Worker. On the free Workers plan a big file might hit the CPU limit; the $5 Workers plan fixes that.
- **Group mode.** `AGENT_MODE=group` with a real group, including `AGENT_TOPICS=true` (the group must be a forum and the bot an admin).

## Known gaps and possible next work

- **Done: language.** Two languages, Uzbek (Latin script) and Russian. The first message or `/start` shows a picker (🇺🇿 / 🇷🇺 buttons); `/uz`, `/ru` switch, `/lang` shows the picker again. The choice is stored per person in the `prefs` table and drives fixed messages, buttons, dates, the per-chat command menu, the `.ics` file, and what Gemini writes (questions, request fields, option summaries). Messages to the travel agent use `AGENT_LANG` (default `uz`), as does the mock agent. Admin output and error alerts stay English. Mock PDFs: Uzbek (apostrophes written as `'`), or English in Russian mode because the PDF's built-in font has no Cyrillic.
- **Pausing the agent.** There's no way to tell the mock agent to stop other than cancelling the trip.
- **Done: missing flight time.** The booking message and trip card have "🕒 Reys vaqtini kiritish".
- **One trip at a time.** `activeTrip` takes the newest open trip; a request untouched for 2 days is not continued (a new message starts a fresh one), and unfinished requests expire after 3 days (unbooked ones after 14). "Cancel" asks first when he has more than one open trip.
- **Not built.** EAS. Email sending (letters are drafted for him to copy). Google Calendar two-way sync (the subscription feed is one-way, refreshed by the phone).
- **Outdated documents.** The original spec, design and slides in `original-docs/` describe the old Go/VPS/Claude stack and need updating if they will be shown to Azizbek.

## Rules

- Never commit secrets. Passport data is never sent to Gemini; only `/passport` stores it, encrypted.
- `npm test` must keep passing. Extend `test/run.mjs` when the flow changes.
