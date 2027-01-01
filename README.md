<p align="center">
  <img src="public/icons/icon.svg" width="120" alt="Tally" />
</p>

<h1 align="center">Tally</h1>

<p align="center">Tell it what you spent. It keeps the books.</p>

I didn't want another expense app with a form. I wanted something I could just talk to: "coffee
4, groceries 23.40 at Coop, train 22.80", said out loud on the way home, and have it all land as
proper entries. That's Tally. Type it, say it, or photograph the receipt, and Gemini turns it
into structured expenses. It's bring your own key: the AI runs on your own Google AI Studio key,
straight from your browser, and nobody but you ever sees your receipts.

<p align="center">
  <img src="docs/screenshots/home.png" width="190" alt="Home: month total, budget bar, entries by day" />
  <img src="docs/screenshots/voice-confirm.png" width="190" alt="A voice note parsed into an entry to confirm" />
  <img src="docs/screenshots/batch.png" width="190" alt="One sentence parsed into three entries" />
  <img src="docs/screenshots/overview.png" width="190" alt="Month overview with category bars" />
</p>

**Try it:** [tally.codesaif.dev](https://tally.codesaif.dev). You'll need a free
[Gemini API key](https://aistudio.google.com/app/apikey).

## What it does

- Three ways to log: type a sentence, hold the mic and talk, or snap a receipt. One sentence can
  become several entries.
- A confirm sheet shows what Gemini understood (amount, what, category, when, note) before
  anything is saved.
- Month total with budget progress, and the month's weeks as columns of what each spent against
  its share of what is left once fixed costs and bills are set aside (an overspend takes the top of
  the column in orange, with its amount, and the weeks ahead shrink). A one-off such as a yearly
  premium can be marked a fixed cost on its entry, so it is shared by the whole month instead of
  sinking the week it was paid in; the
  latest entries, with the full list a tap away. One tap away from Analytics:
  spending by category with shares and like-for-like changes (the first five days of this month
  against the first five of last), fixed costs apart from day-to-day spending, and a drill-down
  into any category with its last six months against their average, its own monthly budget and
  alerts. CSV export.
- A monthly report for every month (total vs budget and the month before, categories, biggest
  expenses, six-month history, an optional two-sentence Gemini summary) that saves as a PDF; the
  first-of-month notification opens it.
- Receipts keep their items: each line with quantity and price, checked against the total, and
  searchable ("milk"). Groceries turns them into a list for the month from what you usually buy, at the
  last price you paid, and ticks it off as new receipts come in.
- Recurring bills: say "Netflix 18.90 every month on the 15th" and it becomes a bill. Tally spots
  the same price on a steady beat in your past entries and offers to keep it, a calendar shows
  what is paid and still to pay (tap a day and say a bill to put it there), and each bill either
  logs itself on the day or asks you first. Home shows the next bill and anything due.
- Apple Pay on iPhone: a Shortcuts automation hands every Apple Pay payment to Tally, which
  either queues it on Home to review or opens straight to the confirm sheet (your choice in
  Settings, one shortcut for both). See [docs/APPLE_PAY.md](docs/APPLE_PAY.md).
- A chat that works on your data: ask in plain language ("how much on coffee this month?"), get
  exact sums by category, merchant or weekday, charts and entry lists, and a button to the right
  screen. Ask it to log, fix, delete, set up a bill or a budget and it proposes the change on a
  card: nothing is saved until you confirm, and changes to entries can be undone. Send a receipt
  photo or talk to it. It remembers what you tell it to (listed in Settings → AI) and keeps earlier
  chats on the device.
- Push notifications: a daily reminder, alerts at 50 / 80 / 100 % of the budget and of each
  category budget, a Monday summary and a first-of-month report.
- English and French. Installable PWA that behaves like a native app.

## Run it locally

Node 22 and npm 10.

```sh
npm install
npm run vapid               # Web Push keys → .dev.vars
npm run db:migrate:local    # local D1 database
npm run dev                 # http://localhost:5173, API on :8787
```

Sign-in needs a Google OAuth client in `.dev.vars` (`.dev.vars.example` explains). Then paste a
Gemini key in Settings and start logging.

```sh
npm run check      # typecheck app + Worker
npm test           # unit tests + Worker tests in workerd with D1
npm run e2e        # Playwright, with Gemini, Google sign-in and push mocked
```

## Under the hood

A Preact PWA and a [Hono](https://hono.dev) Worker on Cloudflare with D1. Audio, text and photos
go from the device straight to Gemini; the Worker only ever stores the resulting entries. Web
Push is implemented with WebCrypto (VAPID, `aes128gcm`), and a cron trigger every 15 minutes
handles reminders and summaries.

- [docs/DEPLOY.md](docs/DEPLOY.md): your own Tally on Cloudflare's free tier.
- [docs/SPEC.md](docs/SPEC.md): the build spec.
- [design/](design/): design round 01, the three layouts this was picked from.

## Privacy

Your Gemini key lives in your browser and is sent only to Google. Tally stores your Google
account id, email and entries, nothing else. Sign-in is Google's OpenID Connect flow run by the
Worker, with no Google script on the page. Export everything as CSV any time; deleting the
account removes all of it.

## License

[MIT](LICENSE)
