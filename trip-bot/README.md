# Trip bot

Two sections: **✈️ Safarlarim** (flight and hotel search, routes, bookings, documents) and **🗂 Kotib** (calendar, reminders, translations, letters). Uzbek or Russian.

A private Telegram assistant for an executive (Azizbek) and a few people the owner gives access to. He sends a message or voice note ("Istanbul, 12 to 15 Nov, morning flight"), approves a request card, and gets three real options with Aviasales and Booking.com links; after booking, the bot keeps his ticket, a calendar file and flight reminders.

It runs on one Cloudflare Worker, a D1 database and the Gemini API. There is no server to rent.

## Where trip requests go (`AGENT_MODE`)

- **`"search"`** (live): no travel agent. The bot searches flights and hotels itself (Gemini with Google Search, plus real Aviasales fares from the Travelpayouts API when `TRAVELPAYOUTS_TOKEN` is set) and shows three options with booking links. He books through the links, then taps "Bron qildim" or sends the ticket.
- **`"group"`**: a real travel agent in a Telegram group. Add the bot to the group and type `/chatid` there to get the ID for `AGENT_CHAT_ID`. If the group has Topics turned on and the bot is an admin, set `AGENT_TOPICS = "true"` to give each trip its own topic.
- **`"mock"`**: a fake agent for testing the agent flow alone. It answers after `MOCK_DELAY_MIN` minutes, sometimes forgets a detail so the bot asks, then "books" and sends test PDFs; the conversation is copied into your chat in italics.

## Setup (about 15 minutes)

You need a Cloudflare account, a Gemini API key from a project with billing turned on, and Node 18 or newer.

1. **Create the bot.** In Telegram, open @BotFather, send `/newbot`, and copy the token.
2. **Install dependencies and log in:**
   ```
   npm install
   npx wrangler login
   ```
3. **Create the database.** Run this, then copy the `database_id` it prints into `wrangler.toml`:
   ```
   npx wrangler d1 create trip-bot
   ```
   Then load the tables:
   ```
   npx wrangler d1 execute trip-bot --remote --file=schema.sql
   ```
4. **Add the secrets.** Each command asks for a value:
   ```
   npx wrangler secret put TELEGRAM_TOKEN    # from BotFather
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put WEBHOOK_SECRET    # any long random string, letters and digits only
   npx wrangler secret put PASSPORT_KEY      # output of: openssl rand -base64 32
   ```
5. **Deploy and connect the bot to Telegram:**
   ```
   npx wrangler deploy
   ```
   Then open `https://<your-worker>.workers.dev/setup?key=<WEBHOOK_SECRET>` in a browser. It points Telegram at the Worker and sets the command menu.
6. **Make the bot yours.** Message the bot. It replies with your Telegram ID. Put that ID in `OWNER_ID` and `ADMIN_ID` in `wrangler.toml`, then run `npx wrangler deploy` again.

## Testing it yourself

- **Save a passport (optional).** Send `/passport FULL NAME, FA1234567, valid until 2031-05-01`. The bot encrypts it and deletes your message. Use fake details while testing.
- **Start a trip.** Send a request as text or a voice note, in Uzbek, Russian or English. A vague request ("Dubai next week") makes the bot ask for what's missing.
- **Run the flow.** Approve the card, wait for the mock agent (or send `/now` to make it answer right away), pick an option, and wait for the documents.
- **Speed up the timers.** In `wrangler.toml`, lower `AGENT_SLA_MIN` (agent-late reminder) and `NUDGE_MIN` (reminders to approve or choose), then redeploy.
- **Trigger flight reminders now.** Flight reminders fire 24 hours and 3 hours before departure. `/fire T-0001` sends them immediately.

Admin commands (from `ADMIN_ID`):

| Command | What it does |
| --- | --- |
| `/invite @username` | Give a person access before they write: their first message lets them in |
| `/users` | Who can use the bot; remove approved people. New people get access with the "✅ Give access" button you receive when they write to the bot |
| `/alltrips` | List recent trips of all users (`/trips` shows your own) |
| `/trip T-0001` | Show one trip's full record |
| `/log 30` | Show the last 30 entries of the audit log |
| `/jobs` | Show the mock agent's pending replies |
| `/inbox [id] [n]` | Everything anyone sent the bot, newest first: text, taps, files (or one person's) |
| `/files [id] [n]` | Photos, voice notes and files people sent, with whether each file is saved; tap `/file_123` to get one back |
| `/chat [id] [n]` | Both sides of one person's chat with the bot; without an id, lists who has written |
| `/health` | Run the self-check now: live Aviasales fares, the file archive, Gemini |
| `/now` | Make the mock agent's pending replies arrive within a minute |
| `/fire T-0001` | Send that trip's pending reminders now |
| `/setstatus T-0001 booked` | Fix a stuck trip by setting its status |

Errors are sent to `OWNER_ID` as they happen.

**Everything sent to the bot is kept.** Each message and button tap is stored as it arrived (table `inbox`), and the file itself (photo, voice note, video, any document up to Telegram's 20 MB limit for bots) is copied into the database within a minute or two (table `inbox_files`), so it is still there if the sender deletes it. Edited messages and emoji reactions are kept as well; an edit is not acted on twice (he is asked once to send the correction as a new message). The `/passport` text is the one thing never stored in plain. Nothing is deleted automatically; the archive stops copying files at `ARCHIVE_MAX_MB` (default 300) and tells you.

**Daily self-check.** Every morning at 06:00 the bot builds real flight options for two routes from the live Aviasales data, writes and reads back a file in the archive, and calls Gemini. If anything fails you get a message. `SELF_CHECK = "off"` in `wrangler.toml` turns it off.

`npm test` runs every flow locally, with Telegram and Gemini faked and SQLite standing in for D1. `npm run test:live` runs a day of use against the real Gemini API (Telegram still faked) and writes a transcript.

## Personal secretary

- **Calendar:** "ertaga 15:00 da Hilton'da uchrashuv" adds an event with a heads-up 30 minutes before (or as asked) and warns about overlaps. "Uchrashuvni soat 16 ga koʻchir" moves it; "kengashni oʻchir" deletes it after one confirming tap. A photo or file of a calendar with marked days (also Word, Excel, PowerPoint), or a message listing several dates, is read and added after he confirms. 🗓 Yil shows the whole year in one message. 📅 Bugun / Ertaga / Hafta show the agenda, trips included. 📲 gives a link that puts everything in the phone's calendar (iPhone: subscribed calendar; Google Calendar: from URL).
- **Reminders:** "har kuni 8 da dori ichishni eslat", "напомни через 20 минут…". Snooze +15 min / +1 h; repeating ones can be stopped.
- **Translation:** "rus tiliga tarjima qil: …", or 🌐 Tarjima to translate every message (text, voice, photo, PDF) until leaving.
- **Letters:** "elchixonaga viza boʻyicha xat yoz" drafts a ready-to-send letter; ✏️ to revise, 🌐 to translate.
- **Morning brief:** at `BRIEF_HOUR` (Tashkent time) the day's plan, if there is one.

## How it fits together

| File | Job |
| --- | --- |
| `src/index.js` | Telegram webhook, `/setup`, and the cron entry. It answers Telegram right away and does the slow work afterwards. |
| `src/flow.js` | The trip flow. Each trip moves `collecting → draft → sent → offers → chosen → booked → done`, or to `cancelled`. Also the buttons, commands and scheduled checks. |
| `src/gemini.js` | The three Gemini calls: request details from text or voice, options from the agent's text, PDF or photo, and a short transcription. |
| `src/agent.js` | Where agent messages go: the real group, or the mock. |
| `src/mock.js` | The fake agent. |
| `src/files.js` | The calendar `.ics` file and the test PDFs. |
| `src/archive.js` | Keeps every message and file sent to the bot. |
| `src/office.js` | Reads Word, Excel, PowerPoint, text and RTF files. |
| `src/health.js` | The daily self-check. |
| `schema.sql` | Tables: `trips`, `travelers` (passport encrypted with AES-GCM), `documents` (Telegram `file_id` only), `reminders`, `jobs` (mock agent), `events` (audit log), `updates` (drops duplicate webhooks). |

The cron runs every minute. It delivers mock-agent replies, reminds a late agent, nudges an unanswered request or unchosen options, sends flight reminders, and closes finished trips.

## Notes

- **Language.** Uzbek or Russian, chosen with flag buttons on first contact and switched any time with `/uz` or `/ru`. He can write or speak in Uzbek, Russian or English either way. Messages to the travel agent use `AGENT_LANG` (`uz` or `ru`). Admin commands and error alerts are in English. All strings are in `src/i18n.js`.
- **Gemini model.** Check that `GEMINI_MODEL` is still a current model name in Google AI Studio before deploying. If it was retired, change it to the current Flash model.
- **Cost.** One trip makes about 3 to 6 Gemini calls. The Cloudflare free plan covers the Worker, a cron trigger every minute, and D1 at this size. If a large voice note or PDF ever hits the free plan's CPU limit, the $5/month Workers plan removes it.
- **Not built yet.** The personal-secretary and EAS sections from the original plan.

## Pictures

The flight options, the year calendar and the welcome are drawn by the bot as pictures (`src/draw.js`, `src/png.js`) and sent as photos, so they look the same in every Telegram app. If a picture cannot be drawn or sent, the same content goes as text. `PICTURES = "off"` in `wrangler.toml` turns pictures off. Preview after a change: `node scripts/preview.mjs <folder>`.
