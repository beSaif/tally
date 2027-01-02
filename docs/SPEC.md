# Tally — implementation spec (v1)

This document is the single source of truth for building Tally. It turns the
design page (`design/index.html`, also hosted at https://tally-design.pages.dev)
plus the owner's decisions into exact, buildable requirements. When something is
not covered here, follow the design page's spirit: Swiss, softened; white
background; thin rules; mono numbers; orange only for something *live*
(recording, AI-filled, top category).

## 0. Decisions (locked)

| Question | Decision |
| --- | --- |
| Layout | **A — Ledger** (home list + composer, voice → confirm sheet, overview with category bars) |
| Icon | **I2 — Receipt** (white receipt, torn edge, on black; orange bar is the total) |
| Name | **Tally** |
| Users | **Multi-user.** Sign in with Google (OpenID Connect code flow + PKCE, run by the Worker); the first sign-in creates the account. Sign-ups can be closed. |
| Extras | **Batch parsing** (C.2: one sentence → several entries), **Ask your data** (C.3: natural-language question over your entries), **French UI** (EN + FR, "Auto" follows the device) |
| Push | **Push notifications, first-class**: daily reminder, budget alerts, weekly summary, monthly report, test notification, actions, per-device management |
| Hosting | Cloudflare Workers (static assets + API) + D1, on a `workers.dev` subdomain |
| AI | Bring your own key for **Google Gemini, OpenAI or Anthropic** (any one is enough; Gemini stays the default for its free tier). Called **from the browser**; keys are stored in `localStorage` on the device only and never sent to our Worker. Two tiers, **fast** (logging, quick answers) and **deep** (analysis), each a provider + model picked per device (§7.7). |

## 1. Repository layout, toolchain, commands

```
tally/
  design/                 the design page (do not modify)
  docs/SPEC.md            this file
  migrations/             D1 SQL migrations (0001_init.sql ...)
  public/                 static files copied as-is: manifest.webmanifest, icons/, fonts/
  scripts/                icons.mjs (pixel icon → PNG/SVG), vapid.mjs (VAPID keys → .dev.vars), setup-cloudflare.mjs
  src/shared/             code shared by Worker and app: api.ts (API contract types), money.ts, dates.ts, constants.ts, schemas.ts (zod)
  src/worker/             the Cloudflare Worker (Hono)
    index.ts              app + router mounting + `scheduled` export  (owned by scaffold; agents add route mounts only if told)
    env.ts                Env type (bindings, vars, secrets)
    lib/http.ts           ApiError, error → JSON mapping, helpers
    lib/auth.ts           sessions, cookie, `requireUser` middleware, same-origin guard
    lib/google.ts         sign in with Google: authorize URL, code exchange, ID-token claims
    lib/db.ts             tiny helpers (uuid, nowMs, row mappers)
    routes/*.ts           one Hono sub-app per resource (auth, settings, categories, entries, summary, export, push)
    push/webpush.ts       RFC 8291 / RFC 8292 Web Push (WebCrypto only)
    push/notify.ts        compose + send notifications, dedup log, budget alerts hook
    push/scheduled.ts     cron handler (every 15 minutes)
    push/strings.ts       EN/FR notification texts
  src/app/                the PWA (Preact + TypeScript + Vite)
    main.tsx, app.tsx     bootstrap, router, auth gate
    sw.ts                 service worker (precache via Workbox injectManifest + push handlers)
    styles/tokens.css     design tokens + base + component classes (ported from the design page)
    i18n/                 en.ts, fr.ts, index.ts (t(), useLang)
    lib/api.ts            typed fetch client for /api
    lib/gemini.ts         Gemini client (text / audio / image → entries; ask-your-data; key check)
    lib/audio.ts          MediaRecorder + WAV re-encoding (16 kHz mono 16-bit)
    lib/image.ts          receipt photo downscale → JPEG
    lib/push.ts           permission + PushManager subscribe/unsubscribe + server sync
    lib/store.ts          app state (@preact/signals)
    screens/              Auth (sign in), Privacy, Setup, Home, Overview, Settings
    components/           Topline, Wordmark, Hero, EntryList, Composer, CaptureSheet, ConfirmSheet, EntrySheet, CategoryBars, AskBox, Icons, ...
  tests/unit/             Vitest (node env): shared helpers, gemini request/response, audio encoder, i18n parity
  tests/worker/           Vitest with @cloudflare/vitest-pool-workers: API + auth + push + scheduled
  e2e/                    Playwright: full flows with mocked Gemini and fake PushManager
  index.html              Vite entry (links manifest, icons, fonts)
  vite.config.ts, wrangler.jsonc, tsconfig*.json, vitest.unit.config.ts, vitest.worker.config.ts, playwright.config.ts
```

Toolchain (pinned majors): TypeScript 5.9, Vite 7, Preact 10 (+ `@preact/signals`), Hono 4, zod 4,
wrangler 4, Vitest 4 + `@cloudflare/vitest-pool-workers` 0.22, `@playwright/test` 1.56 (matches the
sandbox's Chromium 1194), `vite-plugin-pwa` 2 (strategy `injectManifest`), `geist` (self-hosted fonts).

Commands (`package.json`):

| Script | What |
| --- | --- |
| `npm run dev` | Vite dev server on :5173 (proxies `/api` → :8787) + `wrangler dev --port 8787 --test-scheduled` |
| `npm run build` | `vite build` → `dist/` (assets served by the Worker) |
| `npm run preview` | build, then `wrangler dev` serving the built app on :8787 |
| `npm run check` | typecheck app + worker |
| `npm test` | unit tests then Worker tests |
| `npm run e2e` | Playwright (builds, migrates local D1, starts `wrangler dev`) |
| `npm run icons` | regenerate `public/icons/*` from the pixel grid |
| `npm run vapid` | generate VAPID keys into `.dev.vars` (if missing) |
| `npm run db:migrate:local` / `db:migrate:remote` | apply D1 migrations |
| `npm run deploy` | build + remote migrations + `wrangler deploy` |

Conventions: ESM everywhere, strict TypeScript, no `any` without a comment, named exports, small
pure functions in `src/shared` with unit tests, errors as `ApiError(code, status, message)`.
Comments explain *why*, not *what*. Keep dependencies minimal (no UI kit, no CSS framework).

## 2. Design system

### 2.1 Tokens (from the design page, verbatim)

```css
--bg:#FFFFFF; --paper:#F6F6F4; --ink:#0B0B0B; --ink2:#2A2A2A; --mute:#7A7A7A; --faint:#B5B5B5;
--line:#E7E7E4; --acc:#FF4F00; --ok:#1A7F37; --err:#C62828;
--sans:"Geist",ui-sans-serif,system-ui,sans-serif; --mono:"Geist Mono",ui-monospace,monospace;
```

Fonts: **Geist** (400–800) and **Geist Mono** (400–600), self-hosted variable woff2 from the `geist`
npm package in `public/fonts/`, declared in `tokens.css`. Numbers always use `.mono` with
`font-feature-settings:"tnum" 1`. Base font 14px / line-height 1.4. Body background is **white**
(the design page's grey `--paper` is the board behind the phones, not the app).

Radii: field 12px · composer box 14px · button 12px · icon button 10px · sheet top 22px · pill 999px · tabs 10px.
Rules: 1px `--line`; a 1px `--ink` rule separates sections that matter (topline bottom, day-group header bottom, sheet top).
Orange (`--acc`) is used **only** for: recording state, the AI pill dot, the top category bar/colour, new-entry highlight, the wordmark's dot/receipt total bar. Never for buttons (primary buttons are ink).

### 2.2 Component classes (port of the design CSS; the scaffold ships them in `src/app/styles/tokens.css`)

Use these classes rather than inventing new styling. Values are from the design page; a few are
adapted from the 340×720 phone mock to a real viewport (fixed composer and sheets, safe-area insets,
16px inputs so iOS does not zoom on focus).

- `.screen` — column flex, `min-height:100dvh`, horizontal padding 20px, `max-width:520px` centred on desktop.
- `.topline` — flex space-between, mono 11px uppercase letter-spacing .06em, padding 6px 0 10px, 1px `--line` bottom border.
- `.wordmark` — Geist 800 15px letter-spacing -.02em, 18×18 icon with 4px radius before the word.
- `.lbl` — mono 10px uppercase letter-spacing .08em `--mute`.
- `.big` — mono 500, letter-spacing -.05em, line-height .95 (hero 58px with the decimals in `--faint`; overview 46px).
- `.cur` — mono 12px `--mute` letter-spacing .02em.
- `.daygrp` — flex space-between, margin-top 18px, padding-bottom 6px, 1px `--ink` bottom; children mono 10.5px uppercase .08em.
- `.entries li` — grid `40px 1fr auto`, gap 10px, baseline, padding 11px 0, 1px `--line` bottom. `.t` mono 11px mute · `.n` 14.5px/500/-.01em · `.c` 11.5px mute block · `.a` mono 14px/500.
- `.composer` — fixed bottom, padding 12px 16px (16px + safe-area), white gradient from transparent to `#fff` at 22%.
- `.cbox` — flex, gap 8px, 1px `--ink` border, radius 14px, padding 6px 6px 6px 14px, white. Text input inside: flex 1, 16px, placeholder `--faint`.
- `.ibtn` — 40×40 radius 10px grid-centred; `.dark` ink bg white icon; `.acc` orange bg; `.ghost` ink icon transparent bg. Icons 20px, stroke 1.6–1.8.
- `.dim` — fixed inset 0, `rgba(255,255,255,.72)`.
- `.sheet` — fixed bottom, white, 1px `--ink` top, radius 22px 22px 0 0, padding 16px 20px (18px + safe-area), shadow `0 -20px 40px rgba(0,0,0,.06)`, `max-height:88dvh; overflow:auto`.
- `.wave` — flex, gap 3px, height 34px; bars 3px wide, `--acc`, radius 1px.
- `.kv` — grid `86px 1fr`, 1px `--line` top; cells padding 9px 0 with `--line` bottom; odd cells = `.lbl` style (mono 10.5px uppercase mute, padding-top 12px).
- `.btns` — grid `1fr 2fr` gap 8px margin-top 16px. `.btn` — 48px high, radius 12px, 600 15px, 1px `--ink` border; `.primary` ink bg white text; `.acc` orange (not used for actions).
- `.pill` — inline-flex mono 10.5px uppercase .06em, 1px `--line` border, radius 999, padding 4px 9px, `--ink2`; `.on` = ink bg/border, white text. `.dot` 6px orange circle.
- `.bars li` — padding 11px 0, `--line` bottom; `.top` flex space-between baseline margin-bottom 7px (`b` 500 14px, `span` mono 13px); `.track` 4px `--paper`; `.fill` 4px `--ink` (top category: `--acc`).
- `.tabs` — flex, 1px `--ink` border, radius 10px, overflow hidden, margin 14px 0 18px; cells flex 1 centred mono 11px uppercase .06em padding 8px, right border `--ink`; `.on` ink bg white.
- `.quote` — 15px `--mute` (or `--ink2`), line-height 1.45, padding-left 12px, 1px `--faint` left border.
- `.check` — 18px square radius 5px ink bg with 12px white check.
- `.field` — 1px `--ink` border radius 12px padding 10px 12px 12px; `.v` mono 14px flex space-between.
- `.step` — flex gap 4px margin 14px 0 26px; `i` flex 1 height 2px `--line`; `.on` ink.
- `.chips` — flex wrap gap 6px.
- `.hair` — 1px `--line`.

Hero number: integer part in ink, decimals in `--faint` (`1 284` + `.60`), currency as `.cur` after it.

### 2.3 Icons

Line icons (inline SVG components in `components/Icons.tsx`, from the design page):

```
mic:  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>
cam:  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3.5 8h3.2l1.6-2.5h7.4L17.3 8h3.2v11h-17z"/><circle cx="12" cy="13" r="3.4"/></svg>
ok:   <svg viewBox="0 0 12 12" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2 5 8.5l4.5-5"/></svg>
```
Add in the same style (stroke 1.8, round caps): `send` (arrow up), `back` (chevron left), `gear`, `close` (×), `trash`, `bell`, `plus`, `chevron-down`, `stop` (square).

App icon **I2 Receipt**, 16×16 pixel grid (K = `#0B0B0B` background, W = `#FFFFFF`, O = `#FF4F00`):

```
................
...WWWWWWWWWW...
...WWWWWWWWWW...
...WKKKKKWWWW...
...WWWWWWWWWW...
...WKKKWWWKKW...
...WWWWWWWWWW...
...WKKKKWWWKW...
...WWWWWWWWWW...
...WOOOOOOOOW...
...WOOOOOOOOW...
...WWWWWWWWWW...
...WWWWWWWWWW...
...WWWWWWWWWW...
...W.W.W.W.W....
................
```
Rendered with hard edges (`shape-rendering:crispEdges`, nearest-neighbour). Files in `public/icons/`:
`icon.svg` (favicon, 16×16 viewBox), `icon-32.png`, `icon-192.png`, `icon-512.png` (edge-to-edge, the OS rounds corners),
`maskable-512.png` (the 16×16 grid centred in a 20×20 black grid so the receipt sits inside the safe zone),
`apple-touch-icon.png` (180, edge-to-edge). The in-app wordmark uses the same SVG at 18px with 4px radius.

## 3. Screens and flows

Routes (History API, SPA fallback served by the Worker): `/login`, `/privacy` (public), `/setup`, `/` (home), `/overview` (analytics), `/report?m=YYYY-MM`, `/review?w=YYYY-MM-DD`, `/settings`.
Auth gate: unauthenticated → `/login` (the old `/signup` too). Authenticated but `settings.setup_complete` false → `/setup`. A key is optional (no-key mode, §13): a returning person on a new device goes straight to `/`.
Everything renders inside `.screen`; on desktop the column is centred (max 520px) with the composer/sheets aligned to it.
All copy is localised (§4). Strings below are English; FR equivalents live in `i18n/fr.ts`.

### 3.1 Sign in (same visual language as Setup)

- Topline-free. `.step`-free. Wordmark (receipt icon + "Tally") top-left with 8px top padding.
- `h1` 34px/700/-.035em/line-height 1: **"Welcome to Tally."** (two lines). Paragraph 14.5px `--ink2` max 30ch: "Log expenses by typing, talking or snapping a receipt."
- No form. Bottom (`margin-top:auto`): note 12px mute "We only see your email." · `.btn.primary` **"Continue with Google"**, a plain link to `GET /api/auth/google/start?lang=<en|fr>` (a full navigation: the Worker sends the browser to Google and back; no Google script is loaded). While the page leaves, the button reads "…". Under it a 14px underlined link "Privacy policy" → `/privacy`.
- Error line 12px `--err` above the bottom block, from the `error` query the Worker lands with: `cancelled` → "Sign-in cancelled."; `failed` → "Google could not sign you in. Try again."; `signups_disabled` → "Sign-ups are closed on this Tally."; offline (the click is held back) → "You're offline."
- After the callback the browser lands on `/` and the gate takes over: `/setup` (step 1 only if this device has no key; step 2 only if `setup_complete` is false) else `/`. The account is created on the first sign-in, with the default categories of the language the link carried.
- **Privacy** (`/privacy`, public): `.topline` "← BACK" / "PRIVACY", lead "What Tally keeps, and where.", six short sections (`.lbl` + paragraph: account, entries, Gemini, cookies, push notifications, your data is yours) and the repository link. Linked from the sign-in screen, Settings → About and the Google consent screen.

### 3.2 Setup (design 00.1, 00.2)

Step 1 — API key: `.step` (1 of 2 on) · `.lbl` "Step 01 / 02" · `h1` "Bring your own key." · paragraph "Tally uses Gemini to read what you type, say, or photograph. Paste a key from Google AI Studio. The free tier is enough." · `.lbl` "Google AI Studio API key" · `.field` with a password-style input showing the masked key (`AIza••••••••••••••Qx4` style: first 4 + bullets + last 3 once validated) and a `.pill` **Paste** button (reads `navigator.clipboard.readText()`; falls back to focusing the input) · status row (mono 11px): while checking "Checking key…" with a pulsing `.dot`; success: green dot + "Key works · gemini-2.5-flash"; failure: red dot + reason ("Key rejected by Google" / "Model not found: …" / "No network") · link "Get a key at aistudio.google.com →" (`https://aistudio.google.com/app/apikey`, new tab) · bottom: note 12px mute "Your key stays on this device and is only sent to Google." + `.btn.primary` **Continue** (enabled only after a successful check). The check runs automatically 600ms after the input changes (debounced) and on paste.

Step 2 — Defaults (skipped if `setup_complete` is already true): `.step` (both on) · "Step 02 / 02" · `h1` "A few defaults." · `.kv`: **Currency** (select: CHF, EUR, USD, GBP, JPY, CAD, AUD, INR, …; label "CHF — Swiss franc", default from `navigator.language` region: CH→CHF, else EUR/USD/GBP by region, fallback CHF) · **Language** (select: Auto (EN / FR), English, Français) · **Budget** (mono input, right side "/ month", optional; empty = no budget) · `.lbl` "Categories — tap to remove" · `.chips` with `.pill.on` per category (tap toggles off/on; off pills are plain `.pill`) and a trailing `.pill` "+ Add" (turns into an inline input; Enter adds) · bottom `.btn.primary` **Start logging** → `PUT /api/settings {…, setup_complete:true}` + `PUT /api/categories` (replace list) → `/`.

Default categories by language: EN `Groceries, Dining, Transport, Home, Health, Fun, Shopping, Bills`; FR `Courses, Restaurants, Transport, Maison, Santé, Loisirs, Shopping, Factures`.

### 3.3 Home (design A.1)

- `.topline`: left `.wordmark` (tap → `/settings`); right: the **Ledger | Analytics** switch (a two-tab `.views` pill, mono 10.5px uppercase, the current one inked; Analytics pushes `/overview`, Ledger goes back to `/`, so the phone's back button matches, and it returns to the period Analytics was left on; each tab and the gear get a 44px-tall touch area without growing) followed by a 28px ghost calendar icon (tap → `/bills`, §3.10) and a 28px ghost gear icon (tap → `/settings`). Home and Analytics share this top line.
- **The hero is the month**: the month's total is the one big figure, with or without a budget; the week lives on the card of weeks below. While the month loads the figure waits as a faint block.
- Hero (padding 22px 0 18px): `.lbl` "Spent this month" · `.big` 58px total with faint decimals + `.cur` currency · row (margin-top 14px) mono 11px mute: left `"64% OF 2 000"` (only when a budget is set; `round(total/budget*100)`; budget formatted without decimals when whole), right `"26 DAYS LEFT"` (days remaining after today) · `.track` with one `--ink` fill (`--acc` at ≥100%, when the bar is full). Without budget: only the "days left" text, no bar, and a quiet link "Set a monthly budget →" to `/settings?focus=budget`.
- With a budget, under the hero: **the month's weeks, spent against their share** (no title; "This month, week by week" is only its spoken label; above the columns, what is left this week in whole units, "71 left this week"; not shown when the week is over, as its column says it, or when the month's budget is used up). One column per week of the month (Monday–Sunday cut to the month; a one- or two-day end joins its neighbour; `src/shared/allowance.ts`, the same figures chat and the Monday push use), all the same width and height: a full column being the week's share: the fill is what the week spent. Colours go by pace: `--ok` green while a week is within its share (this week: no faster than its days so far allow), `--warn` amber when this week is within its share but ahead of its days, `--err` red when it went over: then the whole column is red with "+123" and "+157%" (of its share) in it. Weeks ahead are a dashed outline of their share of what the month has left after fixed costs and bills; their figure drops as soon as a week overspends. Under each: day numbers ("5–11"), then for past weeks and this one what was spent in whole units with "/191" (the share) under it, for weeks ahead their share. Under the columns, above a hairline, a small key: "Spent / budget, CHF" on the left and "Details ›" on the right. Month budget used up: the weeks ahead read 0 and "NOTHING LEFT TO SPEND UNTIL 1 NOV". Until the month and the bills have loaded: an empty placeholder, never columns without the bills. Tapping the weeks opens the **allowance sheet**: left this month when the week began, this week's share, spent this week, left this week (over: "Over this week 31.41" in `--acc`, never a minus); "Fixed costs come out first. What you don’t spend carries over.", or when over the recovery plan (`recoveryPlan`: what the month has left for day-to-day spending over the weeks ahead, per full week, and what they would have had without the overspend): "Over by 32 this week." (`--acc`) "Keep next weeks to 81, not 92." ("Next week: …" when one is left; "It is the month's last week, so the month ends over budget." / "The month’s budget is spent.") with "About 11 a day."; a link to the budget.
- Bills (§3.10), between the hero and the list: a **Due** card per "ask me first" bill whose day has come (orange "● DUE TODAY" / "● DUE SINCE THU 1 OCT", name, amount, category · cadence, **Not yet** (hidden until tomorrow, remembered on the device) · **Paid it**); a `--paper` strip with the next bill still to come ("Swisscom mobile · Wed 14 Oct", "Next bill · 3 more this month", amount, › → `/bills?d=…`), shown only while it is close (due this month or within 7 days; the calendar has the rest); and the first habit that looks like a bill ("● LOOKS LIKE A BILL", "20 Jul · 20 Aug · 21 Sept, same amount · Monthly", **Not a bill** · **Make it a bill** → the bill sheet).
- "Latest": the newest three entries, grouped by day as in the list below (day totals count the whole day), "ALL ENTRIES →" to `/transactions`. Empty month: mute 14.5px text "Nothing yet. Type a line or tap the mic.".
- The full list lives on `/transactions` (phone: **Ledger**, "← Back" + "ENTRIES" top line, with the composer): entries grouped by day (newest day first, newest entry first within a day) under a month header "OCTOBER 2026 · 1 284.60": `.daygrp` label "TODAY" / "YESTERDAY" / "SUN 04" with the day total on the right; `.entries` rows: time `HH:MM`, name + category (uncategorised shows "Other"; a bill payment carries a repeat glyph), amount (an entry in another currency shows it after the amount, `17.60 EUR`, and under it, mute 11px, what it counts for in the person's currency, `≈ 16.40`; totals add up those converted amounts, §5). Tap a row → **Entry sheet** (§3.7). Rows added in this session get a 1.5s fading `--acc` 2px left bar. At the bottom "SHOW SEPTEMBER →" loads the previous month under its own header; repeatable.
- Pull-to-refresh is not needed; refetch on `visibilitychange` → visible and on `focus`.

### 3.4 Composer (bottom bar)

`.composer > .cbox`: text input (placeholder "Coffee 4.50 — or just talk", Enter sends, no newline) · camera `.ibtn.ghost` (opens a hidden `<input type=file accept="image/*">` with no `capture`, so the system offers the camera and the photo library both; a chosen file → **Capture sheet** in photo mode) · right `.ibtn.dark` is **mic** when the input is empty and **send** (arrow up) when it has text.

Mic behaviour: a tap starts recording (asks for microphone permission the first time) and keeps recording until the sheet's "■ Stop & send" button (or the mic again) sends it, or Cancel drops it; the sheet shows "TAP TO STOP". There is no hold-to-talk. Max 60s (auto-send). Recording uses `lib/audio.ts` (§7.3).

Sending text: shows the Capture sheet in "thinking" state immediately, then the parsed result. The input clears on success and keeps the text on failure.

### 3.5 Capture sheet (design A.2; states: recording → thinking → result | error)

`.dim` + `.sheet`. Header row: left `.lbl` in `--acc`: "● LISTENING · 0:06" (live timer) · right `.lbl`: "TAP TO STOP". Bottom: Cancel · "■ Stop & send". Below: `.wave` with 46 bars animated from the microphone (`AnalyserNode`, 60fps, bar height 4–30px). For text/photo there is no header row; the sheet opens directly in thinking state (photo mode shows a 64px rounded thumbnail of the picture).

Thinking: label "● GEMINI IS LISTENING…" / "● GEMINI IS READING…" (orange dot pulsing), the wave frozen at low amplitude in `--faint`, a 3-line skeleton (`--paper` blocks) where the result will be. Cancelable with an × in the top-right (aborts the request).

Result (single entry): `.quote` with the transcript (voice) or the typed text (text); photo shows the thumbnail instead · row: `.lbl` "Gemini parsed" + `.pill` with `.dot` "AI" · `.kv`: **Amount** (mono 20px/500 `21.00` + `.cur`), **What** (description), **Category**, **When** ("Today, 20:14" / "Yesterday, 12:40" / "Sat 03, 11:20"), **Note** (`--mute`, hidden when empty) · `.btns`: **Edit** (1fr) · **Save** (2fr, primary). The photo thumbnail is a button: a tap shows the receipt full size over everything (×, a tap anywhere or Escape goes back to the sheet).

Tap to fix: each of Amount, What, Category and When is a button (a faint `›` on the right) that opens only that value in place, the rest staying as read: Amount and What as inputs (Enter or leaving the field keeps it; Escape takes back that one value and does not close the sheet), When as `datetime-local` (its picker opened where the browser allows), Category as the `.chips` row, where tapping a chip sets it and returns to the readout, so fixing a category is two taps. **Edit** still opens every field.

Result (several entries, design C.2): row `.lbl` "3 entries found" + `.pill` "● Gemini" · list with `.check` toggles (all on by default; tap toggles; off = `.check` outlined and row at 45% opacity) each row `amount · description · category (· note)` in `.entries`-like grid `auto auto 1fr` · row "Total" `.lbl` + mono 16px/500 `50.20 CHF` (sum of checked; nothing is converted before saving, so other currencies add their own sum: `32.65 CHF + 17.60 EUR`) · `.btns`: **Edit** · **Log 3 entries** (count = checked). Tapping a row's text (not the check) opens it in edit mode inline.

Edit mode: the `.kv` values become inputs: Amount (`inputmode="decimal"`, accepts `12.5`, `12,5`, `12`), What (text), Category (a `.chips` row of `.pill`s, one `.on`, plus "Other"), When (`datetime-local`), Note (text). For a one-off, **Repeats** waits behind a small mute "Repeats…" link under the fields; a tap shows its chip row. **Save** persists. In batch mode, Edit expands every entry into compact editable rows.

Nothing parsed (`entries` empty): `.quote` of the input + Gemini's `reply` line (e.g. "I could not find an amount in that."), `.btns`: for typed text **Close** · **Edit text** (focuses the composer with the text: sending the same words again would find nothing again); for a voice note or photo **Type it** (the transcript into the composer) · **Try again** (record or pick anew).

Error: a 14px `--err` line mapped from the Gemini error code (invalid key → "Gemini rejected your key. Check it in Settings." with a link; quota → "Gemini's free tier is out of requests for now. Try again in a minute."; network → "No connection to Gemini."; bad response → "Gemini answered something I could not read.") + `.btns` **Close** · **Try again**.

Saving: `POST /api/entries { entries:[…] }` with `source` = `voice|text|photo` and `raw_input` = transcript/text/`"photo"`. Close the sheet, scroll the list to top, highlight the new rows, and toast what was logged with an Undo for 6s: "Coffee 4.00 logged · UNDO" (the currency only when it is not the usual one; a long name cut to 20 characters with "…"), "3 logged · UNDO" for several, the bill wording below for a bill. Undo deletes exactly what that save created (a bill's first payment, then the bill). The one-time install offer waits until this toast has gone. On a 4xx/5xx keep the sheet open and show the error line.

**After this** (with a budget, once the allowance is worked out): above the buttons, "AFTER THIS" (a batch: "AFTER THESE") and what this week would have left with the ticked drafts logged, "36 left this week", or in `--acc` "12 over this week" (whole units; `allowanceWith` in `src/shared/allowance.ts`). It follows edits. Not shown when a draft is in another currency (it is converted only once saved); drafts dated in another month count for nothing; a bill counts as a fixed cost.

**Fixed-cost question** (asked once per device): when a single draft is at least 30% of the monthly budget or says rent ("rent", "loyer", "Miete", in its description or note), is not a bill and is not in a fixed category, a `--paper` box asks "Is this a fixed cost, like rent?" with **Count as fixed** (the draft is saved with `fixed: true`; the box then reads "✓ Counted as a fixed cost. Undo") and **Not fixed**. Answering it, or saving while it shows, marks it asked.

Bills: when Gemini says an entry repeats (`repeat`, §7.4), the readout adds a highlighted **Repeats** row ("↻ Monthly, on the 15th") and **When** becomes **First due** (a future day) or **Paid** (today or earlier); below the `.kv`, "WHEN IT COMES DUE" with a two-way switch **Log it for me** (default) | **Ask me first** and a one-line hint; the primary button reads **Save bill**. Edit mode shows the **Repeats** chip row (Just once, Weekly, Monthly, Every 3 months, Yearly) straight away. Saving creates the bill (`POST /api/bills`); when its day has come, its first payment is logged at the same time (`paid_at`). Toast "Netflix saved · first on Thu 15 Oct · UNDO" / "Rent logged · next on Thu 5 Nov · UNDO". In a batch, repeating rows say "↻ Monthly ·" before their category.

### 3.10 Bills (`/bills`, `/bills?id=…`)

A recurring bill comes due on a steady beat (weekly, monthly, every 3 months, yearly) counted from its first due day (§5). Each payment is an ordinary entry linked to the bill. "Log it for me" bills are logged by themselves at 09:00 on their day: every open of Home or the calendar calls `POST /bills/sync` with the device's day. "Ask me first" bills wait on Home's **Due** card.

- **Calendar** (`/bills?d=YYYY-MM-DD`, default today): topline ← Back · ‹ OCTOBER 2026 ›; **Paid** (mute) and **Still to pay** totals for the month, and a "● 2 FOUND" pill when habits look like bills; a Monday-first month grid (day number, a small amount tag on due days; paid days mute; today ringed; the picked day inked with an orange tag); the picked day's bills as rows (↻, name, "Paid · Bills · Monthly · Ask me first", amount; tap → the bill), or "Nothing due · Say a bill to put it on this day." The composer stays at the bottom with "A bill on 30 Oct — or just talk": what is said there is a bill on the picked day (§7.4) and goes through the capture sheet.
- **Found** sheet (the pill): "These look like bills" + one line on how they were found; per habit name, amount, cadence and the days seen, **Not a bill** · **Keep** (→ the bill sheet).
- **Bill sheet** (keeping a habit, editing a bill): the days seen (keep), Amount, What, Category chips, Repeats chips, Next due (date), when it comes due; **Not a bill** / **Cancel** · **Save bill** / **Save**.
- **One bill** (`?id=`): topline ← Back · BILL · Edit; "↻ BILLS · MONTHLY", name 28px/700, amount 48px mono with "CHF · Monthly, on the 14th" (and "About 27.92 a month" for other beats); NEXT with "in 9 days": the next three due days in boxes, the first inked; the when-due switch (saved at once); PAID THROUGH TALLY · SINCE 14 SEPT: the entries that paid it; **Skip this one** · **Mark paid now**; a red **Stop this bill** link (inline confirm; what it paid stays in the ledger).
- Habits ("looks like a bill"): the same description (case-, accent- and space-insensitive) at the same amount, 3+ times 26–35 days apart (monthly, last one ≤ 45 days ago), 4+ times 6–8 days apart (weekly), or 3+ times 84–98 days apart (quarterly), within the last 400 days; never one that already is a bill or was dismissed.

### 3.6 Analytics (design A.3 + C.3)

The screen at `/overview` (the path predates the name).

- `.topline`: the Home top line (§3.3) with Analytics selected.
- `.tabs`: Week · Month · Year as underlined mono text tabs (lighter than the view switch above them; default Month). The period lives in the URL: `?p=week|month|year` and `?d=YYYY-MM-DD` (a day of the period shown; absent = today; a future or invalid day reads as today).
- Period row: `.lbl` with ‹ › arrows: "‹ OCTOBER 2026 ›" (Week: "WEEK 41 · 5–11 OCT"; Year: "2026"). › is disabled beyond the current period.
- `.big` 46px total + `.cur`. Below it mono 11px mute: "12 ENTRIES · AVG 42.80 / DAY" (Week/Month) or "AVG 1 102.30 / MONTH" (Year), and, when the period holds any fixed cost, "FIXED 240.00 · DAY-TO-DAY 1 044.60": counted as the weekly allowance counts them, a category flagged fixed whole, and elsewhere entries marked fixed and bills' payments (each summary row's `fixed_cents`); everything else, uncategorised included, is day-to-day.
- `.bars`: categories sorted by total desc; bars are `--ink`, and one turns `--acc` only once its category is at or past its budget (the accent means "over", never "largest"); widths relative to the top category. Name on the left; when the compared period had any spending, each name is followed (mono 11px mute) by its change: `↑18%` / `↓5%`, "same" when unchanged, "new" when the category had nothing in the compared period (design C.3). **Like for like**: a period still running compares with the same number of days of the one before (5 Oct → 1–5 Sep; `comparableRange`), a finished one with the whole previous period; a caption "BESIDE EACH NAME: CHANGE VS 1–5 SEPT" / "… VS SEPTEMBER" sits above the bars when there is anything to compare (on the desktop dashboard's "Where it went" too). In Month view a category with a budget gets a 2px ink mark on its track at the budget, and its amount turns `--acc` once spent ≥ budget. Uncategorised entries appear as "Other". Right of each name: the category's share of the period total (`32%`, mono 11px mute), the amount and a faint `›`.
- **Category drill-down**: each bar is a button opening a sheet: the category name, its total, "12% OF OCTOBER 2026 · 6 ENTRIES", **Last 6 months** as columns (`GET /summary/months`; the six months ending at the period's month, or the current month for a period still running; the period's month in `--ink`, the others light, values rounded to whole units above each column) with a dashed line at the average of the window's other months that had any entries ("LAST 6 MONTHS · AVG 151"); in Month view with a budget, "114% OF THE 250 BUDGET · 36.10 OVER" (or "… LEFT") and a `.track`; a `.kv` with **Monthly budget** (Set / Change → inline amount, Save, Remove; `PATCH /categories/:id`) and **Fixed cost** (toggle, "Rent, bills, subscriptions."); then the category's entries for the period grouped by day, without the repeated category name. "Other" has no settings, only "Tap an entry to give it a category." Tapping an entry opens the Entry sheet (§3.7); closing that recounts the period and reopens the same category with its new numbers.
- When the period has uncategorised entries: an `--acc` mono link "3 ENTRIES HAVE NO CATEGORY · SORT THEM →" opening the "Other" drill-down.
- Row: mono 11px links: (Month only, ink) "OCTOBER REPORT →" → `/report?m=2026-10` · (mute) "EXPORT CSV →" — `<a href="/api/export.csv?from=…&to=…" download>`.
- **Ask your data** (design C.3): a `.cbox` with placeholder `Ask: "how much on coffee this month?"` and a `.ibtn.dark` send. The answer renders **above** the box as the C.3 paragraph: 26px/700/-.03em/line-height 1.12 with amounts wrapped in `.mono` 500 and the first category name in `--acc` (if the answer contains one). While waiting: three pulsing dots. Only the latest answer is kept. Context sent to Gemini = the entries of the visible period (§7.5). If this device has no key, the box shows "Add your Gemini key in Settings to ask questions." instead.

### 3.6.1 Monthly report (`/report?m=YYYY-MM`)

A month that has begun; anything else (missing, malformed, future) shows last month. `.topline` "← BACK" (to Analytics when the report was the first page) / "REPORT".

- `.lbl` "MONTHLY REPORT" ("MONTH IN PROGRESS" for the current month) · the month name 26px/700 between ‹ › (› disabled at the current month; changes `?m=`).
- `.big` total + currency · with a budget: "55% OF THE 2 000 BUDGET" and a `.track` · "↓4% VS AUGUST (−47.70)" (the month in progress compares like for like: "VS 1–5 SEPT"), or "NOTHING LOGGED IN AUGUST TO COMPARE WITH." · the fixed / day-to-day split as in Analytics.
- Three stats: Entries · Avg / day (over the month's elapsed days) · Busiest day ("Tue 01" with its total).
- With a Gemini key on this device: a `.pill` "✦ SUMMARIZE WITH GEMINI" → `askData` with the month's context and a request for two sentences on where the money went and the biggest change, carrying the compared totals by category. The answer renders under "SUMMARY" (17px/500, amounts mono, first category `--acc`) and is kept in `localStorage` per month, language, total and count, so it shows again without a request until the numbers change. Errors as in Ask.
- **By category**: the Analytics bars with shares and deltas, not tappable. **Biggest expenses**: the five largest entries (date, what, category, amount). **Last 6 months**: monthly totals as columns with the average line, the report's month in `--acc`.
- "Save as PDF" (`.btn.primary`) calls `window.print()` with the document title set to "Tally · September 2026" (the PDF's file name); print styles drop the top line, arrows, actions, the summarize button and toasts. "EXPORT CSV →" for the month.
- A month with nothing logged: "Nothing logged in August."

### 3.6.2 Weekly review (`/review?w=YYYY-MM-DD`)

A two-minute look back at a finished Monday–Sunday week; without `?w=` (or with a week not over yet) it shows last week. Reached from a card on Home and the Dashboard ("Your week · 28 Sept – 4 Oct", "1 436.25 spent · a 2-minute look back", × skips it), shown while last week has entries and is not reviewed on this device; from the desktop sidebar ("Weekly review"); and from the Monday notification. Pure logic in `src/app/lib/review.ts`; no AI unless asked.

- `.topline` "← Back" / "Your week" · `.lbl` "Weekly review" (" · ✓ Reviewed" once done) · the week 26px/700 between ‹ › (› disabled at last week).
- Total + currency; with a budget, "Day-to-day 1 196.25 of the 1 212.60 allowance", a `.track` and "16.35 left unspent" (or, `--acc`, "… over the week's allowance"): the allowance is what Home gave the week (`shared/allowance.ts`), and a week across a month end takes from each month's allowance weeks the share of its days. Without a budget, the link to set one. "33 entries · Fixed 240.00 · Day-to-day 1 196.25".
- With a key on this device: the report's summarize pill (§3.6.1), comparing with "the 4-week average" (cached apart from the month's).
- **Biggest changes · vs your 4-week average**: the three categories that moved most either way (at least one unit) against their average over the four weeks before (only weeks with any entry count): name, "419.30 this week · avg 36.50", "+382.80 ↑1049%". **Biggest expenses**: the three largest. Side by side on desktop.
- **To sort**: the week's entries under "Other", and those whose description is usually (twice or more, over half the time) filed under another category; one tap on a category chip (the usual one first, inked) files it (`PATCH /entries/:id`), the row then reads "✓ Filed under Groceries · Change".
- **Spotted that week**: habits that look like bills (§3.10) seen during the week, with Not a bill / Make it a bill.
- **This week** (last week only): what this week may spend (Home's figure) and each bill occurrence due in it.
- **Done · see you next Monday** records the week in `localStorage` (`tally.reviewed`, per account, last 26 weeks) and goes back.

### 3.7 Entry sheet (edit / delete an existing entry)

Same `.sheet` as the confirm sheet, pre-filled in edit mode (Amount, What, Category, When, Note, and, except on a bill's payment, **Fixed cost**: a toggle with "Shared by every week, not just this one.", on and locked with "Its category is a fixed cost." in a fixed category; it sends `fixed` and the weekly allowance sets the entry aside like a bill's payment), header `.lbl` "Edit entry" + a `trash` ghost icon on the right (one tap deletes, as Undo is there: `DELETE /api/entries/:id`). `.btns`: **Cancel** · **Save** → `PATCH /api/entries/:id`. Deleted entries get a 5s toast naming them, "Migros lunch deleted · UNDO" (undo re-creates it via POST with the same fields). Deleting a bill's latest payment makes the occurrence it paid due again (see `DELETE /entries/:id`); undo then pays that occurrence again (`POST /bills/:id/pay`). A bill's page opens this sheet from its "Paid through Tally" rows.

**Items.** Under the fields, what the receipt lists: product, quantity, the printed name when it differs, the line's price, and whether the lines add up to the total (plus what others owe; 2 cents of cash rounding pass). "Edit items" opens rows to fix, add or remove. An entry without items offers "Scan receipt" (reads a photo for its lines only; the amount stays) and "Add item". The confirm sheet shows the same block for a receipt.

### 3.7.1 Groceries (`/groceries?m=YYYY-MM`)

A phone tab. First use: standing in a shop, one hand, ticking things off; then planning the month; rarely, tidying up. The screen gives room in that order. Nothing here counts as spending.

- **Top**: the title, the month (a native picker, a year back to three months ahead) and "⋯", the products (how often each is wanted, and one name for two names of one thing), shown once there are any.
- **Summary**: what groceries cost this month beside a usual one: "Spent on groceries in January", "80.00 of your usual 200 CHF", a bar (`--acc` once over), "120.00 left" (or "… over") and the month before ("December 210.00"). The usual is the average of the finished months among the last three that had any (`spend` in the plan), in whole units, and is the budget on this page only. It counts every entry in the groceries category, with items or not: the one named Groceries/Courses, else the one most receipts with items are in. Without history there is only the amount. Under it the list: "Still on your list: about 45.00 · 1 without a price", "No prices on your list yet" or "All bought" (`planSummary`); an unknown cost is never shown as 0.00.
- **The list**: "Buy weekly" (fresh) first, then "For the month". The whole row ticks (56px high); the quantity is a chip after the name, left out for one piece; the right end (cost, chevron) opens the sheet to change or remove it. A row ticks itself once that month's receipts hold as much as planned; a tick by hand wins either way. A row ticked by hand stays where it is until 1.2 s after the last tick, so nothing moves under the finger, and a second tap takes it back.
- **Bought**: folded to one line under the list; open it to put something back.
- **Add something to buy**: on phones docked above the tabs, where the composer is on Home; while it has focus, the usual things are offered as chips that narrow as one types.
- **Usually bought**: open while the list is empty (and on desktop), else folded to one line under "Bought": chips (ten, then "N more") with the average quantity; each adds one product at its last price, "Add all N" adds them all (the primary button while the list is empty).
- **What is usual** (`suggestPlan`): bought on two trips or more in the last three finished months. One trip only is a one-off and is not offered. What lasts longer than 45 days (the usual time between trips once there are three, else the AI's `lasts_days`) is not a monthly thing: it is offered under "Now and then", and only once it should run out before the month ends.
- **Bought without a receipt**: an expense in the groceries category without items, named after one thing ("Chicken", 12.00), counts as one of it: it is suggested, priced and ticked off like a receipt's line. Names of shops, meals and trips (`namesProduct`), and names that receipts with items carry too, do not.
- **How often**, per product, in both the list's sheet and Products: "Let Tally decide" (the default), "Every month", "Now and then", "Don't suggest". The choice always wins. "Every month" puts the product on each new list by itself (this month's and the next one's), once: taken off by hand, it stays off.
- **Now and then**: folded to one line under "Usually bought"; not offered again in a month it was bought in.
- **Desktop** (≥ 1024px): the list with the add field on top (two columns from 1240px), and a column beside it with the summary and the usual things.

### 3.8 Settings

`/settings` is a short list, one row per page with what it is set to now and a chevron: **AI** (the fast model in effect, or "No key yet"), **General** (currency · budget a month · language), **Categories** (count), **Notifications** (on/off on this device), **Apple Pay** (which switches are on), **Account** (email); then Install (when not installed) and the About links. Each row opens `/settings/<ai|general|categories|notifications|applepay|account>` (an unknown one redirects to the list) with a big title and its controls; its back button reads "← Settings" when the list was the page before, else "← Back" (history back, falling back to the list). On desktop the list stays in a left column and the page shows beside it (`/settings` shows AI). Deep links: the budget prompt → `/settings/general?focus=budget`, AI key errors → `/settings/ai`, the test notification → `/settings/notifications`. Rows inside pages use `.kv` (label left, value/control right).

1. **AI** (`/settings/ai`) — API key (masked; "Change" `.pill` opens an inline field with the same live check as setup; "Remove" clears it from this device) · Model (text input, default `gemini-2.5-flash`; the check uses it) · link "Get a key at aistudio.google.com →" · note "Stored only in this browser." · **Chat memory**: what the chat was asked to remember, each with Forget (§7.7).
2. **General** (`/settings/general`) — Currency, Language, Budget (same controls as setup; save on change via `PUT /api/settings`).
3. **Categories** — `.chips` of `.pill.on` (a budget or fixed cost shows quietly in its chip: "Fun 60", "Bills fixed") and the hint "Tap one to set its budget."; tap → a sheet with the category's **Monthly budget** and **Fixed cost** (as in the drill-down, §3.6) and, at its foot, "Remove this category" → inline "Remove Dining? Entries keep their history as Other." confirm; "+ Add". Replacing via `PUT /api/categories`.
4. **Notifications** (§8) — a master row "Notifications on this device" with a toggle (`.pill` ON/OFF style switch) → permission + subscribe. When the browser does not support push, show the reason ("This browser cannot receive notifications." / iOS not installed: "Add Tally to your Home Screen first." with a short how-to). When on: rows **Daily reminder** (toggle) + **Reminder time** (`<input type=time>`) + **Only if nothing was logged** (toggle) · **Budget alerts** (toggle; "At 50, 80 and 100%") · **Weekly summary** (toggle; "Monday morning") · **Monthly report** (toggle; "First day of the month") · **Send a test notification** (`.btn`) · **Devices**: list of subscriptions (user agent summary, "this device" pill, trash to remove).
4a. **Apple Pay** (§3.11) — **Review on Home** (`apple_pay.inbox`) and **Open Tally to confirm** (`apple_pay.open`) toggles. With either on: a "Working · last payment received …" line once the shortcut has been heard from, then three steps: add the shortcut ("Add shortcut" copies the person's link and opens `APPLE_PAY_SHORTCUT_URL`; without one, "Copy your Tally link" and the five build steps), the Transaction automation, a test payment. "Make a new link" replaces the key.
5. **Account** — Email · Sign-in "With Google" · **Log out** (`.btn`) · **Delete account** (`.btn` with `--err` text; confirm by typing the email, which the server checks as well).
6. **Install** — shown when not running standalone: Android/desktop: `.btn` "Install Tally" (uses the captured `beforeinstallprompt`); iOS: the Share → "Add to Home Screen" how-to.
7. **About** — "Tally v{version}", link to the GitHub repo, link "Privacy policy →" to `/privacy`; "Design round 01" link to `/design/` is **not** shipped (design folder is not part of the build).

### 3.9 Global behaviours

- Amounts render as `formatAmount(cents)` → `1 284.60` (narrow no-break space U+202F thousands separator, dot decimals, always 2 decimals) regardless of UI language (Swiss convention, as in the design).
- Dates render via `Intl.DateTimeFormat` with locale `en-CH` / `fr-CH`; uppercase in labels via CSS.
- Toasts: bottom-centred just above the composer, ink background, white 13px text, one line when it fits, 4–5s, one at a time. Moving to another screen hides a toast left from the one before (one shown in the last second, as the result of that move, stays; sticky ones stay).
- Install offer: a one-time toast "Add Tally to your Home Screen · INSTALL", after the second entry logged on the device, once that save's "logged · Undo" toast has gone, at the top of the screen (not over the entry just saved), never pushing another toast aside.
- Phone tab bar: each icon has its name under it (Home, Groceries, Analytics, Bills); the full list of entries counts as Home.
- Chat on phones: a round outlined button floating at the right end of the tab bar's row, on every screen with tabs. It lies over nothing (list, composer, toasts), goes under sheets, and hides with the tab bar while the keyboard is up. Chat itself has no tab bar but a Back button. On desktop Chat is in the sidebar.
- Offline: the shell loads from the service worker; API calls fail with a toast "You're offline." (dismissed when the connection is back). Captures never get lost (`lib/outbox.ts`, IndexedDB, per account):
  - A parse that fails for lack of a connection offers **Keep for later** (primary) next to **Discard** (voice, photo, or something kept) or **Close** (typed text, which stays in the composer). The raw text / voice note / photo is kept with its capture time.
  - A save that fails offline closes the sheet with "Saved here. Syncs when you're online."; the entries wait in the outbox with a client id and show in the list as **Pending** (counted in totals, not editable until synced). `POST /api/entries` is idempotent on `client_id`, so a retry never stores an entry twice.
  - Home shows a quiet **Waiting · N** pill. On `online`, when the app comes back to the front, and on a tap of the pill, waiting entries are sent and kept captures are read again (as of their capture time), opening the normal confirm sheet one at a time. Closing that sheet is done with it; closing an error sheet of a kept capture leaves it kept.
  - The loaded months (up to 6) and the bills list are kept in localStorage per account (removed on sign-out). A month that cannot be fetched offline shows its last copy with "Offline · last updated HH:MM" on Home, All entries, the Dashboard and Transactions, instead of the error state.
- Keyboard: Enter sends in the composer; Escape closes sheets; sheets trap focus.
- Accessibility: all icon buttons have `aria-label`s; the wave is `aria-hidden`; colour is never the only signal (text labels accompany orange states).
- Multi-device: on `visibilitychange` → visible, refetch the current month and settings.

### 3.11 Apple Pay (iOS Shortcuts)

No web app can read Wallet or other apps' notifications, so an iOS Shortcuts "Transaction" automation hands each Apple Pay payment over: it runs the shared "Log to Tally" shortcut, which POSTs `{ merchant, amount }` to the person's link (`/api/payments/incoming/<key>`) and opens `open_url` from the answer when there is one. One shortcut serves both settings, so switching between them needs nothing on the phone; with both off the Worker answers `{ saved: false, open_url: null }` and nothing happens.

- **Review on Home**: the payment is queued; Home (and the desktop Dashboard) shows "N Apple Pay payments to review", newest first, three then "Show all". A row opens the capture sheet; × dismisses it. Logging it removes it from the queue.
- **Open Tally to confirm**: `open_url` is `/?pay=1&merchant&amount[&card][&at][&pid]` (`pid` when it was queued too). Home reads it once settings are in, clears it from the address, and opens the capture sheet; with the setting off it only toasts. iOS opens it in Safari, not the Home Screen app (Settings says so).
- Either way the payment goes through the capture flow as text "`merchant amount`" with the source label "Apple Pay": the AI picks the category and description; the time is the payment's (the shortcut's `at`, else when it arrived); exactly one entry, never a bill, never a chat question.

## 4. Internationalisation (EN / FR)

- `settings.language`: `'auto' | 'en' | 'fr'`. Resolved language: if `auto`, `fr` when any of `navigator.languages` starts with `fr`, else `en`.
- `src/app/i18n/en.ts` and `fr.ts` export the same `Dict` type (compile-time parity; a unit test also asserts key parity). `t('key', {params})` with `{count}` plural variants via keys `key_one` / `key_other`.
- The resolved language and the device time zone are sent with push subscriptions so the Worker can localise notifications per device (§8).
- Gemini prompts tell the model the user's language; descriptions are kept in the language the user spoke/wrote.
- French typography: a narrow no-break space before `:`, `?`, `!`, `%` in UI strings (e.g. `80 % du budget`).

## 5. Data model (D1 / SQLite) — `migrations/`

Timestamps `*_at` are **Unix milliseconds** (INTEGER). `occurred_at` is the user's **local wall-clock time**
as `YYYY-MM-DDTHH:MM` (TEXT, minute precision, no offset) because expenses are grouped by the user's day.
Amounts are **integer minor units** (`amount_cents`) with a 3-letter `currency`. IDs are `crypto.randomUUID()`.

**Other currencies.** Every total (hero, day groups, Analytics, report, budgets, push) is in the person's
currency (`settings.currency`). An entry paid in another one keeps its own amount and currency, and
`entries.home_cents` holds what it counts for: `amount × rate(home) / rate(currency)` with the reference
rates of the entry's day (Frankfurter `https://api.frankfurter.dev/v2/rates?date=…&base=EUR`: ECB and
other central banks; a day still to come takes today's), rounded to the minor unit. In the person's own
currency `home_cents = amount_cents`. Rates are fetched by the Worker when an entry or bill payment is
written (at most 8 days per request) and kept per day in `fx_rates` for every account. When the service
cannot be reached `home_cents` stays NULL and totals count `amount_cents` as it is until the next read of
that period (`GET /entries`, `/summary`, `/summary/months`, `/export.csv`) fills it in. Changing
`settings.currency` recomputes `home_cents` of every entry.

```sql
users(id PK, google_sub UNIQUE NOT NULL (Google's stable account id), email UNIQUE NOT NULL (verified by Google, lower-cased), created_at)
sessions(id PK = sha256(token) hex, user_id FK→users ON DELETE CASCADE, created_at, expires_at, user_agent)
settings(user_id PK FK→users CASCADE, currency 'CHF', language 'auto', budget_cents NULL, model 'gemini-2.5-flash',
         setup_complete 0, notif_reminder 0, notif_reminder_time '20:30', notif_reminder_only_if_empty 1,
         notif_budget 1, notif_weekly 1, notif_monthly 1, created_at, updated_at)
categories(id PK, user_id FK CASCADE, name NOT NULL, position INT 0, created_at, UNIQUE(user_id, name COLLATE NOCASE))
entries(id PK, user_id FK CASCADE, amount_cents INT ≥ 0, currency, description NOT NULL, category_id FK→categories ON DELETE SET NULL,
        occurred_at TEXT, note NULL, source 'text'|'voice'|'photo'|'manual', raw_input NULL, created_at, updated_at)
  INDEX entries(user_id, occurred_at)
entries.home_cents INT NULL (what it counts for in settings.currency; see "Other currencies" above; 0006)
fx_rates(day 'YYYY-MM-DD', currency, per_eur REAL > 0, PRIMARY KEY(day, currency)) (units per euro on that day; EUR = 1)
bills(id PK, user_id FK CASCADE, amount_cents INT ≥ 0, currency, description, category_id FK→categories ON DELETE SET NULL,
      cadence 'weekly'|'monthly'|'quarterly'|'yearly', anchor 'YYYY-MM-DD', next_due 'YYYY-MM-DD', mode 'auto'|'ask', created_at, updated_at)
  INDEX bills(user_id, next_due)
entries.bill_id FK→bills ON DELETE SET NULL (the bill an entry paid), entries.fixed 0/1 (0007: a fixed cost on its own, set aside from the month's budget like a bill's payment or an entry in a fixed category), entries.bill_due 'YYYY-MM-DD' NULL (the occurrence it paid; NULL before 0005)
entries.split_with TEXT NULL, entries.owed_cents INT ≥ 0 DEFAULT 0, entries.settled_at INT NULL (0010: a shared cost; amount_cents is only the person's share, owed_cents what split_with owes them; settled_at stamps "Settled")
entry_items(id PK, entry_id FK→entries CASCADE, position, name (as printed), product, product_key (case and accents folded), quantity REAL > 0, unit 'pcs'|'kg'|'l', amount_cents INT NULL (whole line; NULL unknown, < 0 a discount), fresh 0/1, lasts_days INT NULL (0013: the AI's estimate of how long the line lasts)) INDEX(entry_id, position) (0012: what a receipt lists; never counted in totals)
entries.items_skipped 0/1 (0012: no longer used; it marked old notes the former converter was to leave alone)
plan_items(id PK, user_id FK CASCADE, month 'YYYY-MM', product, product_key, quantity REAL > 0, unit, price_cents INT NULL (one unit, home currency), fresh 0/1, checked NULL|0|1 (NULL follows what was bought), created_at, UNIQUE(user_id, month, product_key, unit)) (0012)
product_habits(user_id FK CASCADE, product_key, product, habit 'monthly'|'sometimes'|'never', PRIMARY KEY(user_id, product_key)) (0013: no row, Tally decides)
plan_seeded(user_id FK CASCADE, month, product_key, PRIMARY KEY(user_id, month, product_key)) (0013: "every month" products already put on that list)
bill_dismissals(user_id FK CASCADE, key (folded description '|' amount), created_at, PRIMARY KEY(user_id, key))
push_subscriptions(id PK, user_id FK CASCADE, endpoint UNIQUE, p256dh, auth, user_agent, lang 'en', tz 'UTC', created_at, last_seen_at, failures 0)
notification_log(user_id FK CASCADE, kind, period_key, sent_at, PRIMARY KEY(user_id, kind, period_key)) INDEX(sent_at)
reminder_skips(user_id FK CASCADE, day 'YYYY-MM-DD', PRIMARY KEY(user_id, day)) INDEX(day)
memories(id PK, user_id FK CASCADE, text 1..300, created_at) INDEX(user_id, created_at) (0009: facts the chat was asked to remember, ≤ 50)
```

A bill's occurrence k is `anchor` + k × cadence, clamped to the month's last day (a bill on the 31st falls on
28 Feb and is back on the 31st in March); `next_due` is the first occurrence not paid or skipped yet.

The first sign-in of a Google account creates the `users` row, a `settings` row with defaults and the
default categories for the language the sign-in link carried (`?lang=en|fr`). Later sign-ins find the row
by `google_sub` and follow a changed Google address. `0002_google_sign_in.sql` rebuilt `users` for this
(no account existed yet) and dropped `login_attempts`.

## 6. API contract (Worker, Hono, all under `/api`)

Types live in `src/shared/api.ts` (authoritative). JSON in/out. Errors are
`{ "error": { "code": string, "message": string } }` with codes:
`unauthorized` 401 · `validation` 400 · `not_found` 404 · `rate_limited` 429 · `forbidden` 403 · `internal` 500.

Auth: cookie `tally_session` (HttpOnly; `Secure` when the request is https; `SameSite=Lax`; `Path=/`; 30 days;
renewed when < 15 days remain, at most once a day). State-changing requests must carry `Content-Type: application/json`
(or be the CSV/empty-body endpoints listed) and, when an `Origin` header is present, it must match the
request origin (else 403). `requireUser` middleware puts `{ id, email }` on `c.var.user`.

| Method & path | Body → Response |
| --- | --- |
| `GET /auth/google/start?lang=en\|fr` | 302 to Google's authorization endpoint (scope `openid email`, `prompt=select_account`, PKCE S256, `state`, `nonce`) after setting the cookie `tally_oauth` = `state.nonce.verifier.lang` (HttpOnly, Lax, `Path=/api/auth/google`, 10 min). 500 `internal` when no client is configured. |
| `GET /auth/google/callback?code&state` | Google's return (a navigation, so outcomes are redirects). Clears `tally_oauth`. `error=` → `/login?error=cancelled`; no cookie, foreign `state` or no code → `/login?error=failed`; the code is exchanged at the token endpoint (client secret + verifier) and the ID token's claims are checked (`iss`, `aud`, `exp`, `nonce`, `sub`, `email` with `email_verified`), any failure → `/login?error=failed`; the user is found by `sub` (a changed address is followed) or created, unless `SIGNUPS_ENABLED="false"` → `/login?error=signups_disabled`; an address held by another account → `/login?error=failed`. Then a session (replacing one already in the cookie) and 302 `/`. |
| `POST /auth/logout` | → 204, deletes the session, clears the cookie. |
| `GET /auth/me` | → `{ user, settings, categories }` (bootstrap). 401 if no session. |
| `DELETE /auth/account` | `{ email }` (the account's own, as confirmation; else 400) → 204, cascades everything. |
| `GET /settings` · `PUT /settings` | `Partial<SettingsInput>` → `{ settings }`. Validates currency (3 upper letters), language, `budget_cents` (null or 0..1e9), model (1..80 chars), notification fields (`reminder_time` `HH:MM`). A `currency` in the body recomputes every entry's `home_cents` (§5). |
| `PATCH /categories/:id` | `{ budget_cents?: number\|null (≥ 100), fixed?: boolean }` (at least one) → `{ category }`. 404 if not the user's. Names change through PUT, which keeps both fields. |
| `GET /categories` · `PUT /categories` | PUT `{ categories: Array<{ id?: string, name: string }> }` replaces the list in order: existing ids are kept/renamed/re-positioned, missing ids are deleted (entries → `category_id = NULL`), new names are created. Names trimmed, 1..40 chars, unique case-insensitively. → `{ categories }`. |
| `GET /entries?from=YYYY-MM-DD&to=YYYY-MM-DD` | inclusive day range, ≤ 366 days → `{ entries }` ordered by `occurred_at DESC, created_at DESC`. `Entry` carries `home_cents` (§5, null while no rate is known); summaries and totals use `home_cents ?? amount_cents`. |
| `POST /entries` | `{ entries: NewEntry[] }` (1..50) → 201 `{ entries }`. `NewEntry = { amount_cents, currency?, description, category_id?: string\|null, category?: string\|null (name; resolved case-insensitively to an id, unknown → null), occurred_at, note?, source, raw_input?, client_id? }`. `client_id` (8–64 of `A–Z a–z 0–9 _ -`) is the device's id for the entry: one already stored for the account is not inserted again, and the response returns the stored entry in its place. Triggers budget alerts (§8.4). |
| `PATCH /entries/:id` | `Partial<NewEntry>` → `{ entry }`. 404 if not the user's. Triggers budget alerts. |
| `GET /shared` · `POST /shared/settle` · `POST /shared/reopen` | Shared costs. `NewEntry` and `PATCH` take `split_with?: string\|null` (trimmed; empty = not shared) and `owed_cents?` (0 without a name). GET → `{ balances: [{ name, owed_cents (in the person's currency, at the entry's own rate), entries }] }`: open entries (owed, not settled), grouped by name ignoring case and accents, biggest first. GET also lists `settled`: the latest 30 paid-back entries, the latest settled first. Settle `{ name }` stamps `settled_at` on that person's open entries, `{ ids }` on just those (open, shared, the person's own) → `{ settled, settled_at, ids }`; 404 when nothing matches. Reopen `{ ids }` clears `settled_at` (undo, "Still owed") → `{ reopened }`; 404 when none was settled. The app's **Owed to you** page (`/owed`; in the desktop sidebar, and "Everything owed to you ›" under Home's owed lines and in their sheet) lists each person with their total, each open entry with a box to tick it off as paid back, "All paid back" per person, and "Paid back" history with "Still owed"; ticking a row or settling shows a 5s toast with Undo. Totals, budgets and analytics only ever count `amount_cents`. |
| `DELETE /entries/:id` | → 204. When the entry is its bill's latest payment, the bill's `next_due` goes back to the occurrence it paid (`bill_due`; for older payments without one, the occurrence before `next_due`), if that is still on the bill's beat. Deleting an older payment leaves the bill as it is. |
| `GET /entries/search?q&c&from&to&min&max` | Transactions' search over every month (all keys optional). `q`: words (each must match description, note or category, case-insensitive), plain amounts (`12.50` matches `amount_cents`/`home_cents` exactly, or the text), bounds (`>50`, `<=20`) and ranges (`20-50`) on `home_cents ?? amount_cents`. `c`: comma-separated category ids, `none` for uncategorised. `from`/`to`: inclusive days, either may be open. `min`/`max`: amounts. → `{ entries (newest first, ≤ 1000), count, total_cents }` (count and total cover every match). |
| `POST /entries/bulk` | `{ action: 'update', changes: [{ ids, patch: { category_id?, fixed? } }] }` → `{ entries, deleted: 0 }` (several changes let an undo restore each entry's own value), or `{ action: 'delete', ids }` → `{ entries: [], deleted }`. ≤ 1000 ids; other users' ids are ignored. Deleted bill payments are walked newest first, so the bill steps back as single deletes would. |
| `GET /bills` | → `{ bills }` ordered by `next_due`. `Bill = { id, amount_cents, currency, description, category_id, category_name, cadence, anchor, next_due, mode, created_at, updated_at }`. |
| `POST /bills/sync` | `{ today: 'YYYY-MM-DD' }` → `{ bills, logged }`: logs every "auto" bill occurrence up to `today` (09:00, at most 24 per bill) as an entry and moves the bill on. Each payment is guarded by the `next_due` it was decided on, so repeating the call logs nothing twice. Triggers budget alerts. |
| `POST /bills` | `NewBill = { amount_cents, currency?, description, category_id?, cadence, first_due, mode, paid_at?: 'YYYY-MM-DDTHH:MM', source?, raw_input? }` → 201 `{ bill, entry }`. With `paid_at` the first occurrence is logged as an entry and `next_due` is the next one; else `entry` is null. At most 200 bills. |
| `GET /bills/:id` | → `{ bill, entries }` (the 12 latest entries that paid it). 404 if not the user's. |
| `PATCH /bills/:id` | `Partial<{ amount_cents, description, category_id, cadence, next_due, mode }>` (at least one) → `{ bill }`. A `next_due` on the bill's beat keeps `anchor`; a new cadence or a day off the beat makes `next_due` the new anchor. |
| `DELETE /bills/:id` | → 204. Entries that paid it stay (`bill_id` → NULL). |
| `POST /bills/:id/pay` | `{ due, occurred_at? }` → `{ bill, entry }`: logs the due occurrence (default `due`T09:00) and moves on. `due` ≠ the bill's `next_due` → 409 `validation` (another tap or device was first). Triggers budget alerts. |
| `POST /bills/:id/skip` | `{ due }` → `{ bill }`; 409 as above. |
| `GET /bills/suggestions?today=` | → `{ suggestions: [{ key, description, amount_cents, currency, category_id, cadence, seen: string[], next_due }] }` (≤ 5, rules in §3.10). |
| `POST /bills/suggestions/dismiss` | `{ key }` → 204 ("Not a bill"). |
| `GET /summary/months?from=YYYY-MM&to=YYYY-MM` | → `MonthsSummary` = `{ months: [{ month, total_cents, count, by_category: [{ category_id, name, total_cents, count, fixed_cents }] }] }`, every month of the range oldest first (empty months included), at most 24. Categories within a month sorted like `/summary`. |
| `GET /summary?from&to&prev_from?&prev_to?` | → `Summary` = `{ from, to, total_cents, count, by_category: [{ category_id, name, total_cents, count, fixed_cents, prev_total_cents? }], by_day: [{ day, total_cents, count }], previous?: { total_cents, count } }`. Categories sorted by `total_cents` desc; uncategorised as `{ category_id: null, name: null }`. `fixed_cents`: the part of the row that is a fixed cost on its own (entries marked fixed, bills' payments). |
| `GET /memories` · `POST /memories` · `DELETE /memories/:id` | GET → `{ memories }` oldest first. POST `{ text }` (trimmed, 1..300) → 201 `{ memory }`; 400 `validation` at 50. DELETE → 204, 404 if not the user's. |
| `GET /export.csv?from&to` | With any of `q`, `c`, `min`, `max` (an empty `q=` will do, for a range open at one end) it exports exactly what `GET /entries/search` finds, oldest first, as `tally-filtered….csv`. Otherwise `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="tally-<from>_<to>.csv"`. Header `date,time,amount,currency,description,category,note,source,id,home_amount,home_currency`; RFC 4180 quoting; amounts as `12.50` (`home_amount` empty while no rate is known); UTF-8 BOM. |
| `POST /payments/incoming/:key` (or `POST /payments/incoming` with `Authorization: Bearer <key>`) | The shortcut; no session or Origin. `{ merchant (1..120), amount: string\|number, card?, at? (ISO; its wall-clock minute is kept) }`, or `{ text (1..1000) }` in place of merchant and amount (the whole payment as text, kept as the merchant with an empty amount) → `{ saved, open_url }` (201 when queued, else 200). Unknown or malformed key → 401. Queues only with `apple_pay.inbox`, at most 100 waiting (429). |
| `GET /payments` | → `{ payments: [{ id, merchant, amount, card, occurred_at, created_at }] }`, newest first. |
| `DELETE /payments/:id` | → 204 (logged or dismissed); 404 if not the user's. |
| `GET /payments/link` · `POST /payments/link` · `DELETE /payments/link` | → `{ url, created_at, last_used_at }`; POST makes a new key (201), replacing the old; DELETE removes it (204). The key is stored as is so the link can be copied again: it can only hand over payments, never read data. |
| `GET /groceries/plan?month&today` | → `GroceryPlan`: the month's list, each with `bought` (from that month's receipts, same product and unit), `suggestions`: the average of the finished months among the 3 before (a running month only when there is nothing else), at the last price, without one-offs, and `sometimes` (§3.7.1). For this month and the next it first adds the "every month" products not put there yet. |
| `POST /groceries/plan` · `PATCH` / `DELETE /groceries/plan/:id` | `{ month, items: NewPlanItem[] }` (1..300; a product already listed takes the new values) → 201; patch and delete → 204. |
| `GET /groceries/products` · `POST /groceries/products/rename` | Every product with the printed names seen for it; `{ from, to }` renames it on all receipts and lists, merging into `to` when that exists. |
| `PUT /groceries/products/habit` | `{ product, habit: 'monthly'\|'sometimes'\|'never'\|null }` → 204; null leaves it to Tally. |
| `GET /push/vapid-public-key` | → `{ key }` (base64url of the 65-byte uncompressed P-256 public key). |
| `GET /push/subscriptions` | → `{ subscriptions: [{ id, endpoint, user_agent, lang, tz, created_at, last_seen_at }] }`. |
| `POST /push/subscribe` | `{ subscription: { endpoint, keys: { p256dh, auth } }, user_agent?, lang, tz }` → 200 `{ id }` (upsert on endpoint; re-subscribing updates keys/lang/tz/`last_seen_at`; an account keeps at most 10 devices, the least recently seen are dropped). |
| `PATCH /push/subscriptions/:id` | `{ lang?, tz? }` → 204. |
| `DELETE /push/subscriptions/:id` | → 204. |
| `POST /push/test` | `{ endpoint?: string }` → `{ sent: number }` (that device, or all of the user's devices). |
| `POST /push/skip` | `{ day: 'YYYY-MM-DD' }` → 204 (no reminder that day). |

Validation with zod schemas from `src/shared/schemas.ts`; `validation` errors list the first issue path in `message`.
All list endpoints are scoped by `user_id`. No endpoint ever returns another user's row (404, not 403).

## 7. Gemini contract (browser-side, `src/app/lib/gemini.ts`)

### 7.1 Transport

`POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with headers
`x-goog-api-key: <key>` and `Content-Type: application/json`. Default model `gemini-2.5-flash`.
Request: `{ systemInstruction: { parts:[{text}] }, contents:[{ role:'user', parts:[…] }], generationConfig:{ temperature:0.2, responseMimeType:'application/json', responseSchema, thinkingConfig:{ thinkingBudget:0 } } }`.
If the API answers 400 mentioning `thinking`/`thinkingConfig` (older or newer models), retry once without `thinkingConfig`.
Parse `candidates[0].content.parts.map(p=>p.text).join('')` as JSON (strip ```json fences if present). Validate with zod (`schemas.ts`), coerce `amount` → `amount_cents = Math.round(amount*100)`.
Errors → `GeminiError` with `code: 'invalid_key' (400 API_KEY_INVALID / 403) | 'model_not_found' (404) | 'quota' (429) | 'network' | 'bad_response' | 'unknown'`, `status`, `message`. Respect an `AbortSignal`.

### 7.2 Key check

`GET https://generativelanguage.googleapis.com/v1beta/models/{model}` with `x-goog-api-key`. 200 → `{ ok:true, model }`; 400/403 → `invalid_key`; 404 → `model_not_found`; fetch failure → `network`.

### 7.3 Inputs

- **Text**: `parts:[{text: userText}]`.
- **Voice**: `MediaRecorder` (preferred mimeType order: `audio/webm;codecs=opus`, `audio/mp4`, `audio/ogg;codecs=opus`, default). On stop, `lib/audio.ts#blobToWav16k(blob)` decodes with `AudioContext.decodeAudioData`, mixes to mono, resamples to 16 000 Hz with an `OfflineAudioContext`, and writes 16-bit PCM WAV. Send `parts:[{inlineData:{mimeType:'audio/wav', data: base64}}, {text: 'Transcribe and extract the expenses.'}]`. If decoding fails, send the original blob with its mimeType. Max 60s.
- **Photo**: `lib/image.ts#downscaleToJpeg(file, 1600, 0.85)` via canvas (respects EXIF orientation through `createImageBitmap(file, { imageOrientation:'from-image' })` when available). `parts:[{inlineData:{mimeType:'image/jpeg', data}}, {text:'This is a receipt. Extract the expense(s).'}]`.

### 7.4 System instruction (parse)

```
You turn what a person typed, said, or photographed into expense entries.
Now: {weekday} {YYYY-MM-DD} {HH:MM} ({timeZone}). Currency: {currency}. The person's language: {language}.
Categories (use exactly one of these names, or "Other"): {list}.
Rules:
- Return one entry per purchase. "groceries 23.40, coffee 4 and the train 22.80" is three entries.
- amount is the number the person pays, in {currency}, as a decimal number. Words like "forty-two" are numbers. If they say an amount was split ("we split it", "half each"), amount is their share and note states the total.
- If another currency is named, keep that currency code in "currency" and mention it in the note.
- description: short, specific, Title Case for names ("Migros lunch", "TPG ticket", "Dinner, Bains des Pâquis"); no amounts, no dates.
- occurred_at: ISO local "YYYY-MM-DDTHH:MM". Resolve "yesterday", "this morning", "Saturday". Default to now. Receipts: use the printed date/time if legible.
- category: the best match from the list; otherwise "Other".
- note: only useful extras (split, who with, half fare); else null. What a receipt lists goes in items, not here.
- A receipt is one entry with its lines in items, in the printed order: every line, none left out. Without a receipt, items is [] (unless they name what they bought in one shop: "Coop 12: milk 3.40, bread 4").
- items: name: the item as printed ("M-Drink Milch 1L").
- items: product: what it is in plain words, without brand, shop or pack size, singular, the same for every shop: "M-Drink Milch 1L" and "Coop Vollmilch" are both "Milk". In the person's language.
- items: quantity and unit: how many packs ("pcs"); "kg" only for goods weighed at the till (1.234 kg of bananas). A pack size is not a quantity: one 500 g pasta is 1 pcs.
- items: fresh: true when it does not keep for a month (milk, bread, fruit, vegetables, fresh meat), false for what does (rice, pasta, frozen, cleaning, drinks).
- items: lasts_days: about how many days one person takes to use up the whole line before buying it again: 2 milk 8, toast 7, pasta 20, olive oil 90, shampoo 90, a spice 300, shoe polish 700. 0 for what is not used up (a lamp, scissors).
- items: price is what the whole line costs (2 x 1.70 is 3.40), after a discount printed for that line; null when it cannot be read, never a guess. A discount on the whole receipt is its own line with a negative price. Totals, VAT, payment, change and loyalty points are not items.
- items: Products bought before; when an item is one of these, use exactly that product name: {list}. (only when there are any)
- confidence: 0..1 for the whole entry.
- repeat: "weekly", "monthly", "quarterly" or "yearly" when the person says it comes back on that beat ("every month", "each year", "every 3 months", rent, a subscription they name as monthly); otherwise "none".
- For a repeating bill, occurred_at is the day it is due next: "Netflix 18.90 every month on the 15th" said before the 15th is due on the 15th of this month, after it on the 15th of next month. Without a day, now.
- transcript: the verbatim words for audio; the input text for text; "" for images.
- If nothing is an expense, return entries: [] and a one-sentence reply in the person's language saying what was missing.
```

From the bills calendar (§3.10) one more line follows: `The person picked {weekday} {YYYY-MM-DD} in their bills calendar: what they say is a bill due that day. Use that day for occurred_at, and repeat "monthly" unless they name another beat, or "none" if they say it is just once.` The app also forces that day onto `occurred_at`.

Response schema (OpenAPI subset, `responseSchema`):

```json
{"type":"object","properties":{
  "transcript":{"type":"string"},
  "entries":{"type":"array","items":{"type":"object","properties":{
    "amount":{"type":"number"},"currency":{"type":"string"},"description":{"type":"string"},
    "category":{"type":"string"},"occurred_at":{"type":"string"},
    "note":{"type":"string","nullable":true},"confidence":{"type":"number"},
    "repeat":{"type":"string","enum":["none","weekly","monthly","quarterly","yearly"]},
    "items":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"product":{"type":"string"},"quantity":{"type":"number"},
      "unit":{"type":"string","enum":["pcs","kg","l"]},"price":{"type":"number","nullable":true},"fresh":{"type":"boolean"},"lasts_days":{"type":"integer"}}}}},
    "required":["amount","currency","description","category","occurred_at","confidence"],
    "propertyOrdering":["amount","currency","description","category","occurred_at","note","confidence","repeat","items"]}},
  "reply":{"type":"string","nullable":true}},
 "required":["transcript","entries"],"propertyOrdering":["transcript","entries","reply"]}
```

### 7.5 Ask your data

Plain-text answer (`responseMimeType: 'text/plain'`, temperature 0.3, thinking off). System instruction:
"You answer questions about a person's expenses. Answer in {language} in one or two short sentences with
exact amounts in {currency} (format 1 284.60). Only use the data below. If the data cannot answer, say so.
Period: {label} ({from}..{to}). Total: {total}. By category: {name total, …}. Entries (date time amount category description | note):" followed by up to 400 entry lines (newest first; an entry in another currency adds what it counts for, `4.50 EUR (≈ 4.05 CHF)`; if more, say "…and N more" in the context). Then `contents:[{role:'user', parts:[{text: question}]}]`.

### 7.6 Module interface (frozen; the frontend builds against it)

```ts
export type GeminiConfig = { apiKey: string; model: string };
export type Lang = 'en' | 'fr';
export type ParseContext = { now: Date; timeZone: string; currency: string; language: Lang; categories: string[]; billDay?: string };
export type ParsedEntry = { amount_cents: number; currency: string; description: string; category: string | null; occurred_at: string; note: string | null; confidence: number; repeat: Cadence | null };
export type ParseResult = { transcript: string; entries: ParsedEntry[]; reply: string | null };
export type ParseInput = { kind: 'text'; text: string } | { kind: 'audio'; blob: Blob } | { kind: 'image'; blob: Blob };
export type AskContext = ParseContext & { periodLabel: string; from: string; to: string; totalCents: number; byCategory: Array<{ name: string; totalCents: number }>; entries: Array<{ occurred_at: string; amount_cents: number; currency: string; home_cents?: number | null; description: string; category: string | null; note: string | null }> };
export type KeyCheck = { ok: true; model: string } | { ok: false; code: GeminiErrorCode; message: string };
export type GeminiErrorCode = 'invalid_key' | 'model_not_found' | 'quota' | 'network' | 'bad_response' | 'unknown' | 'aborted';
export class GeminiError extends Error { code: GeminiErrorCode; status?: number }
export function checkKey(cfg: GeminiConfig, opts?: { signal?: AbortSignal }): Promise<KeyCheck>;
export function parseExpenses(cfg: GeminiConfig, input: ParseInput, ctx: ParseContext, opts?: { signal?: AbortSignal }): Promise<ParseResult>;
export function askData(cfg: GeminiConfig, question: string, ctx: AskContext, opts?: { signal?: AbortSignal }): Promise<string>;
// lib/audio.ts
export function blobToWav16k(blob: Blob): Promise<Blob>;           // throws if undecodable
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer; // pure, unit-tested
export class Recorder { start(onLevel:(levels:Float32Array)=>void): Promise<void>; stop(): Promise<Blob>; cancel(): void; readonly mimeType: string }
// lib/image.ts
export function downscaleToJpeg(file: Blob, maxSide: number, quality: number): Promise<Blob>;
```

Key storage: `localStorage['tally.gemini.key']`; model comes from server settings. Never log the key; never send it to `/api`.

> **Superseded by §7.7** for transport: `parseExpenses` and `askData` now take a `ResolvedModel` (provider, model, key) instead of `GeminiConfig`, `GeminiError` is an alias of `AiError`, and the HTTP calls live in `lib/ai/providers/*`. Prompt building, media preparation and parsing stay in `lib/gemini.ts`.

### 7.7 Providers, model routing and chat

**Providers.** `src/app/lib/ai/` holds a provider-neutral contract (`types.ts`), one entry point (`client.ts`: `generate`, `checkKey`, `listModels`, `transcribe`) and an adapter per provider:

| | Endpoint (from the browser) | Auth | Audio in | Notes |
| --- | --- | --- | --- | --- |
| Gemini | `generativelanguage.googleapis.com/v1beta` | `x-goog-api-key` | yes | native JSON schema; thinking off by `thinkingBudget: 0` |
| OpenAI | `api.openai.com/v1/chat/completions` | `Authorization: Bearer` | `*-audio*` models only; others transcribe via `/v1/audio/transcriptions` | `response_format: json_object` |
| Anthropic | `api.anthropic.com/v1/messages` | `x-api-key` + `anthropic-dangerous-direct-browser-access: true` | no | schema described in the system prompt |

Errors map to the same codes on every provider (plus `audio_unsupported`); keys are redacted from every message.

**Keys and models (per device).** Gemini keeps `tally.gemini.key`; OpenAI/Anthropic keys share `tally.ai.keys` (JSON), all tagged with the owning account. `tally.ai.models` holds the picked `{fast, deep}` provider + model. `resolveModel(tier)`: the pick if its provider has a key; else fast = Gemini with the account's `model` setting, or the first provider with a key and its default fast model; deep = the fast provider's default deep model. Defaults live in `lib/ai/models.ts`; Settings offers each provider's live model list.

**Routing.** Logging never pays for a big model:
1. A typed message starting with `deep:` / `/deep` (or `ask:` / `/ask`) skips the model and goes straight to the chat as a deep (quick) question.
2. Everything else goes to the **fast** model's single parse call, whose JSON now also carries `intent: log|ask` and `depth: quick|deep` (§7.4 schema). `log` → the confirm sheet as before. `ask` → the chat, on the fast model for `quick` and the deep model for `deep`.
3. Voice with a fast model that cannot take audio is first transcribed by a provider that can (the fast one, else Gemini, else OpenAI); with none, `audio_unsupported`.

**Chat (`/chat`, `lib/chat.ts`).** A conversation with follow-ups that can also change things. The system prompt carries now, currency, language, categories, the month-to-date summary, the budget allowance, the chat memory and the action rules; the model fetches the rest with tools (`lib/chat-tools.ts`, at most 10 rounds; reads run together, writes one at a time). Quick: fast model, thinking off, short. Deep: deep model, thinking on, a direct answer, the key numbers and 2–4 suggestions grounded in the data. The composer has a Deep toggle; each answer shows "Quick · model" or "Deep · model".

Tools come in four kinds:

| Kind | Tools | What the person sees |
| --- | --- | --- |
| read | `get_summary`, `list_entries` (category, search, fixed costs filters), `aggregate_entries` (by category / merchant / weekday / day / week / month, exact sums, averages, shares), `get_monthly_totals`, `list_bills` (one bill's payments, suggestions), `get_budgets` | a step ("Added up by merchant") |
| display | `show_entries`, `show_chart` (bars or columns, from exact totals), `open_screen` (Analytics with a category open, a bill, a report, Bills on a day, …) | a card under the answer |
| write | `add_entries`, `update_entries`, `delete_entries`, `save_bill`, `bill_action` (pay, skip, delete), `set_budget` (month or category) | a proposal card; **nothing changes until Confirm**. List cards have a tick per row. Entry changes can be undone while the page lives |
| memory | `remember`, `forget` | saved at once (`/api/memories`), with Undo; Settings → AI → Chat memory lists them with Forget |

Entries, bills and memories are referenced by an 8-character id in brackets that tool output shows; the app resolves it to the full id it has seen. When the person confirms, cancels or undoes a card, the next message tells the model so (`(Note from the app: …)`).

Answers stream (Gemini `:streamGenerateContent?alt=sse`, OpenAI and Anthropic `stream: true`) with live steps; a finished answer folds its steps under "N steps". "- " lines render as a list. A photo in the composer goes to the model with the question (a receipt becomes an `add_entries` proposal); the mic records, transcribes (`pickTranscriber`) and sends. Conversations are kept on the device per account (`tally.chat.v2.<userId>`: the current one and up to 15 earlier ones under History, photos dropped, tool results trimmed).

## 8. Push notifications (first-class)

### 8.1 Client (`lib/push.ts`, Settings §3.8, `sw.ts`)

- Support check: `'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window`. iOS Safari supports Web Push only when installed to the Home Screen (`navigator.standalone`), so when not supported on iOS show the install how-to.
- Enable: `Notification.requestPermission()` → `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` with the key from `GET /api/push/vapid-public-key` (base64url → Uint8Array) → `POST /api/push/subscribe` with `{ subscription: sub.toJSON(), user_agent: navigator.userAgent, lang, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }`.
- On every app start when permission is `granted`: read `pushManager.getSubscription()`; if present, re-`POST /subscribe` (cheap upsert with the current lang, tz and user agent) so the server stays current and knows which device was seen last.
- Disable on this device: `sub.unsubscribe()` + `DELETE /api/push/subscriptions/:id`.
- Preferences (reminder on/off, time, only-if-empty, budget, weekly, monthly) are **account-wide** settings (`PUT /api/settings`).
- `sw.ts`: `push` → `event.waitUntil(self.registration.showNotification(payload.title, { body, tag, data:{ url, kind }, icon:'/icons/icon-192.png', badge:'/icons/badge-96.png' (monochrome receipt on transparent), actions, renotify:false, lang }))`; `notificationclick` → if `action === 'skip'` → `fetch('/api/push/skip', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ day }) })` then close; else focus an open client (`clients.matchAll({type:'window', includeUncontrolled:true})`) and `navigate(url)` or `clients.openWindow(url)`. `pushsubscriptionchange` → re-subscribe with the stored key and POST to `/api/push/subscribe`.
- Deep links: `/?compose=1` focuses the composer; `/overview?p=month` opens the month in Analytics; `/report?m=2026-09` the monthly report; `/review` last week's review.

### 8.2 Payload (JSON, encrypted end-to-end by Web Push)

```ts
type PushPayload = { kind: 'reminder'|'budget'|'weekly'|'monthly'|'test'; title: string; body: string; url: string; tag: string;
                     lang: 'en'|'fr'; day?: string /* reminder: local day for "skip" */; actions?: Array<{ action: 'log'|'skip'|'open'; title: string }> };
```

### 8.3 Server: Web Push (`push/webpush.ts`, WebCrypto only — no Node APIs)

- VAPID (RFC 8292): ES256 JWT `{ aud: origin(endpoint), exp: now+12h, sub: VAPID_SUBJECT }` signed with the P-256 private key; header `Authorization: vapid t=<jwt>, k=<publicKey base64url>`.
- Encryption (RFC 8291, `aes128gcm`): ephemeral ECDH P-256 key pair; shared secret with the subscription's `p256dh`; `IKM = HKDF(salt=auth, ikm=shared, info="WebPush: info\0" || ua_public || as_public, 32)`; `CEK = HKDF(salt16, IKM, "Content-Encoding: aes128gcm\0", 16)`; `NONCE = HKDF(salt16, IKM, "Content-Encoding: nonce\0", 12)`; record = plaintext || 0x02 (single record, padding delimiter); body = salt(16) || rs(4, 4096) || idlen(1, 65) || as_public(65) || ciphertext.
- Request: `POST endpoint` with headers `Content-Type: application/octet-stream`, `Content-Encoding: aes128gcm`, `TTL: 86400` (reminder/test: 3600), `Urgency: normal` (budget: high), `Authorization`. 201/200 → ok; 404/410 → delete the subscription; 429/5xx → `failures++` (delete after 5 consecutive); 400/401/403 → log and `failures++`.
- Functions: `generateVapidKeys()` (for the script), `sendWebPush(sub, payload, vapid, { ttl, urgency })`, plus exported primitives so tests can verify against the **RFC 8291 Appendix A test vector** (inject salt and ephemeral key).
- Secrets/vars: `VAPID_PUBLIC_KEY` (base64url raw 65 bytes), `VAPID_PRIVATE_KEY` (base64url of the 32-byte `d` scalar — i.e. JWK `d`), `VAPID_SUBJECT` (`mailto:` or https URL). Locally in `.dev.vars` via `npm run vapid`.

### 8.4 Server: what gets sent, when (`push/notify.ts`, `push/scheduled.ts`)

Cron `*/15 * * * *`. For every user with ≥1 subscription, group subscriptions by `tz`; for each tz compute the local time of the run (`Intl.DateTimeFormat` with `timeZone`) and send what is **due**, i.e. whose window is open:

| Kind | When (local) | Condition | `period_key` | Content |
| --- | --- | --- | --- | --- |
| `reminder` | from `notif_reminder_time` until 59 min after (never early; a window past midnight belongs to the day it opened on) | `notif_reminder` and no `reminder_skips` row for the day and (not `only_if_empty` or no entries that day) | `YYYY-MM-DD@<tz>` | EN "Anything spent today? One sentence is enough." · actions **Log now** (`/?compose=1`), **Skip today** |
| `weekly` | Monday 09:00–09:59 | `notif_weekly` and ≥1 entry last ISO week | `YYYY-Www@<tz>` of last week | title "Last week: 256.90 CHF" · body "Groceries led at 41% · 12 entries" (or "+8% vs the week before" when previous week > 0), and with a monthly budget " · This week: 82 CHF to spend" (what is left of the new week, whole units; "This week: nothing left to spend" at 0) · url `/review` |
| `monthly` | 1st, 09:00–09:59 | `notif_monthly` and ≥1 entry last month | `YYYY-MM@<tz>` of last month | title "September: 1 284.60 CHF" · body "64% of your budget · Groceries 412.30 led" (no budget: "Groceries 412.30 led · 38 entries") · url `/report?m=YYYY-MM` of last month |
| `budget` | immediately after `POST/PATCH /entries` (via `ctx.waitUntil`; once per month the batch touches) | `notif_budget`, a budget is set, the entry's month is the current local month of the device tz (use the first subscription's tz), and total ≥ threshold not yet logged | `YYYY-MM:50`/`:80`/`:100` | 50 → "Halfway through your budget" · 80 → "80% of your budget" · 100 → "Budget reached"; body "1 620.00 of 2 000 CHF · 17 days left" · url `/overview?p=month` · urgency high. Only the **highest** newly-crossed threshold is sent; all crossed thresholds are logged. |
| `budget` (category) | same moment and conditions, for each category with a `budget_cents` (no overall budget needed) | as above, against that category's month total | `YYYY-MM:cat:<id>:50`/`:80`/`:100` | "Dining: halfway through its budget" · "Dining: 80% of its budget" · "Dining: budget reached"; body as above · tag `budget-<id>` (does not replace the overall alert) · url `/overview?p=month`. |
| `test` | `POST /push/test` | — | not logged | "Notifications are on" · "This is how Tally will nudge you." |

Dedup: insert into `notification_log` **before** sending (`INSERT OR IGNORE`; if no row was inserted, skip). `<tz>` in the keys is the device zone (or `UTC` when the runtime does not know it), so each zone a person has devices in gets its own copy at its own local time. If no device accepted the message but a targeted subscription remains, delete the row again so a later run in the window (or, for budget alerts, the next entry write) retries. A delivery only resets `failures`; `last_seen_at` changes only on `POST /push/subscribe`, which the client therefore repeats on every app start. Each cron run counts its D1 queries (every statement, batched or not), starts no new item past 40 and leaves the rest to the next run in the window; it also deletes `reminder_skips` older than 60 days (UTC) and `notification_log` rows older than 90 days. Localise per subscription `lang`; amounts formatted with `formatAmount`. Strings in `push/strings.ts` (EN + FR, see §4 typography).

## 9. PWA

- `public/manifest.webmanifest`: `name "Tally"`, `short_name "Tally"`, `description`, `start_url "/"`, `scope "/"`, `display "standalone"`, `background_color "#FFFFFF"`, `theme_color "#FFFFFF"`, `lang "en"`, icons (192, 512, maskable 512), `shortcuts` (Log an expense → `/?compose=1`; Analytics → `/overview`).
- `index.html`: `<meta name="theme-color" content="#FFFFFF">`, `viewport-fit=cover`, `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style default`, `apple-mobile-web-app-title Tally`, `<link rel="apple-touch-icon">`, `<link rel="icon" href="/icons/icon.svg">`, `<link rel="manifest">`.
- Service worker via `vite-plugin-pwa` `injectManifest` from `src/app/sw.ts`: Workbox `precacheAndRoute(self.__WB_MANIFEST)`, `cleanupOutdatedCaches`, navigation route → `index.html` **except** `/api/*`; `/api/*` is never cached; `skipWaiting` on message; the app shows a toast "Update ready · RELOAD" when a new SW is waiting.
- The Worker serves `dist/` as static assets with `not_found_handling: "single-page-application"` and `run_worker_first: ["/api/*"]`.

## 10. Testing

- **Unit (node)**: `formatAmount`, `parseAmount`, period helpers (ISO week, month/year ranges, days left), CSV escaping, Gemini request builder (exact body), response parsing (fenced JSON, missing fields, zod failures → `bad_response`), WAV encoder header/bytes, i18n key parity, push payload builder.
- **Worker**: Google sign-in start (redirect parameters, cookie) and callback (PKCE code exchange, claim checks, account creation per language, repeat sign-ins, address change, every refusal) against a stand-in token endpoint (`vi.spyOn(globalThis, 'fetch')`); logout/me; signups disabled; cookie flags; origin check; delete by email; settings validation; categories replace semantics (rename keeps id, delete nulls entries); entries CRUD + batch + range validation + user isolation; summary math incl. previous period + by_day, and month by month; CSV content; push subscribe/upsert/list/delete/skip; webpush RFC 8291 vector + VAPID header shape; scheduled: reminder window match, only-if-empty, skip, dedup, weekly/monthly keys, budget thresholds (highest only, logged all), subscription cleanup on 410.
- **E2E (Playwright, Chromium 1194 at `/opt/pw-browsers`, viewport 390×844, DPR 2)**: Gemini mocked with `page.route('https://generativelanguage.googleapis.com/**')` returning fixtures; `PushManager.subscribe` faked via `addInitScript`; Google replaced by `e2e/support/fake-google.ts`, a local authorize + token endpoint that `wrangler dev` is pointed at with `--var`. Flows: sign in → setup (key check) → text log (single) → batch (three entries) → edit one → overview totals & bars → export CSV (download) → ask → settings: notifications on, test → logout → sign in again → data still there. Screenshots saved to `e2e/__screenshots__/` (git-ignored) for visual review against the design.

## 11. Security

- Sign-in is Google's: OpenID Connect code flow with PKCE, `state` kept in an HttpOnly cookie (against login CSRF, compared in constant time), `nonce` bound to the ID token. The ID token comes straight from Google's token endpoint over TLS in exchange for the client secret, so its claims are checked but its signature is not (OpenID Connect Core §3.1.3.7). Session token 32 random bytes (base64url) in the cookie, SHA-256 hex in `sessions.id`.
- No passwords, so nothing to throttle or reset; sign-ups closed by `SIGNUPS_ENABLED="false"`.
- Same-origin check for mutating requests; `SameSite=Lax`; JSON content-type required; CSV via GET with cookie only.
- Headers on HTML responses are set by Cloudflare assets; the API adds `Cache-Control: no-store`.
- AI keys (Gemini, OpenAI, Anthropic) never reach the Worker; requests go from the device straight to the chosen provider. Push payloads are end-to-end encrypted. No analytics, no third-party scripts, fonts self-hosted.
- Offline: what was captured or saved waits on the device (§3.9); analytics, bills actions and settings still need a connection.

## 12. Deployment

- `wrangler.jsonc`: name `tally`, `main src/worker/index.ts`, assets `dist/`, D1 binding `DB` (`database_name: tally`, `database_id` placeholder patched by `scripts/setup-cloudflare.mjs`), `triggers.crons ["*/15 * * * *"]`, `vars.SIGNUPS_ENABLED "true"`, observability on.
- Secrets: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (`wrangler secret put`). The Google OAuth client (type "Web application") lists `https://<app>/api/auth/google/callback` and the localhost callbacks as redirect URIs; its consent screen links `/privacy`. The vars `GOOGLE_AUTH_URL` / `GOOGLE_TOKEN_URL` override Google's endpoints (only the e2e tests do).
- GitHub Actions: `ci.yml` (check, unit + worker tests, build, e2e) on push/PR; `deploy.yml` on push to `main` when `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets exist: install → build → `wrangler d1 migrations apply tally --remote` → `wrangler deploy`.
- README: one-time setup (`npm i`, `npm run vapid`, `npm run setup:cloudflare`, secrets), local dev, tests, deploy, limitations.

## 13. Implementation notes and deviations (as built)

Recorded after the build so the spec stays honest. Each item is deliberate.

- **Voice result header** (§3.5): after Gemini answers, the sheet keeps the A.2 header and wave but reads "VOICE NOTE · 0:06" with a × and a grey wave, because orange marks only a live recording. Text results carry a "You wrote" label and photo results a "Receipt photo" label (C.2 style).
- **Tap to talk only** (§3.4): the sheet covers the composer (as in A.2), so "tap the mic again" is not reachable; a "■ Stop & send" button in the sheet does it. Hold-to-talk was dropped: the permission prompt took the press with it on iPhone and a "release to send" hint lingered, so every recording now ends with Stop & send. iOS asks a Home Screen web app at every launch, and again a while after the microphone was released; Tally does not hold the microphone between notes to get around that.
- **Deltas** (§3.6): a 0% delta is shown whenever the previous period had a total for that category.
- **Inputs** are 16px where the design draws 14px, so iOS does not zoom on focus; with the viewport locked (§9 / native feel) this is belt and braces.
- **Notification click**: an open Tally window is routed in-app through a message instead of `client.navigate` (no reload). Notification URLs are limited to the app's own paths.
- **App, not web page**: the viewport is locked (`maximum-scale=1`, `user-scalable=no`, `interactive-widget=resizes-content`), pinch/double-tap zoom are also blocked by script for iOS Safari, overscroll bounce and pull-to-refresh are off, UI chrome is not selectable (quotes, answers and fields are), long-press callouts are off, phone/date/address auto-detection is off, and the composer/sheets follow the on-screen keyboard through `--kb` from the visual viewport (`src/app/lib/native-feel.ts`, `styles/native.css`).
- **Push subscribe** (§8.1): the client re-posts the subscription on every app start (and on a language change), since `last_seen_at` only moves on that call and picks the zone for budget alerts.
- **Scheduler** (§8.4): dedup keys carry the device zone, kinds are due for the hour after their time, each run has a D1 query budget of 40, claims are released when no device accepted a message, and old `reminder_skips`/`notification_log` rows are pruned. Budget alerts are queued once per month a batch touches. Accounts keep at most 10 devices.
- **Sign in with Google** (§3.1, §6): replaced email + password before any account existed. The sign-in link carries the UI language so the first sign-in gets the right default categories; a sign-in over an existing session replaces it; an address that already belongs to another account is never handed over.
- **`parseAmount`**: a single separator followed by exactly three digits is a thousands separator (`1,000` → 1 000.00); `0,500` stays 0.50.
- **CSV export**: user-written columns are prefixed with an apostrophe when they start with `=`, `+`, `-`, `@`, tab or CR so spreadsheets never run them as formulas.
- **Offline outbox** (§3.9): kept captures and waiting entries in IndexedDB; `client_id` (migration 0010) makes the entry create idempotent; the last copy of the list stands in offline.
- **Push client** (§8.1): the service worker registration is resolved before notification permission is requested; the stored device id is kept until the server confirms the delete (a failed delete is retried on the next call); deleting the account leaves push untouched unless the deletion succeeds, after which only the browser-side subscription is dropped.
- **Home list**: when the month turns while the app is open, the new month goes on top and earlier loaded months are kept; "SHOW <MONTH> →" can go back past the account's first month to reach a back-dated entry; an entry saved into a month that is not loaded is placed by reloading rather than dropped. Entries dated in a future month appear when that month arrives.
- **Coming back to the app**: one `onAppVisible` helper drives the bootstrap refresh, the ledger refresh and the service-worker update check, on `visibilitychange` and window focus, at most every 2 s and never right after registering.
- **Key check** (§3.2, §3.8): changing the model string re-checks the key only after a 600 ms pause, like typing the key itself.
- **No-key mode** (§3.2–3.5, round 02 audit): Tally works without an AI key. Setup's key step shows a three-step guide for a free Gemini key (sign in to Google AI Studio with the same Google account → Create API key → copy, come back, Paste; the same guide is in Settings → AI) and "Skip for now — type entries yourself". A quota, network or odd answer from the key check shows an amber line with Retry and turns Continue into "Continue anyway" (saves the key); only a rejected key or unknown model blocks. Simple lines ("coffee 4", "tram 3.60", "4.50 café", "groceries 23,40 at Coop") are read on the device by `lib/quickparse.ts` whether or not there is a key, and offline too: one amount, at most four words and a place after at/chez/à/@; any date, beat, split, second number or question goes to the AI. The category is the one last used for the same thing in the loaded entries, else an EN + FR keyword map onto the person's categories (by default name in either language). With a key and a connection, a simple line whose category neither finds ("Manor 45") still goes to the AI. The sheet then reads "Read instantly" (no AI pill). Without a key, a richer line opens the entry form ("Fill in the rest", its one number as the amount, a keyword-map category), a question (ending in "?") opens the chat, which says how to add a key, voice and the receipt button open a sheet "Add a free key to talk or snap receipts." (Type it · Add a key), and an Apple Pay payment uses its merchant and amount. While the empty composer has focus, up to three chips show the most frequent entries (same thing, same amount; bills' payments left out); a tap opens the sheet filled in for now ("Same as before"). The empty Home offers three example lines that fill the composer.
