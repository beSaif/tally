# Apple Pay payments (iOS Shortcuts)

A web app can't read Apple Wallet or other apps' notifications. Since iOS 17, though, a
Shortcuts **Transaction** automation runs whenever you pay with a card in Wallet, and it gets the
merchant and the amount. Tally uses that: one shortcut sends each payment to Tally, and Tally
does what Settings → Apple Pay says:

| Review on Home | Open Tally to confirm | What happens when you pay |
| --- | --- | --- |
| off | off | Nothing (the shortcut runs and Tally ignores it) |
| on | off | The payment waits on Home until you log or dismiss it |
| off | on | Tally opens with the payment in the confirm sheet |
| on | on | Both: confirm it now, or leave it on Home for later |

Nothing is logged without you confirming it. The AI picks the category and the description from
the merchant's name, as it does for typed text.

## For people using Tally

Everything is in **Settings → Apple Pay**. Turn on a switch, then follow the three steps
shown there: add the shortcut (your personal link is copied for you to paste once), create the
automation (Shortcuts → Automation → + → Transaction → your cards → Run Immediately → Next →
"Log to Tally"), and pay once to check. "Working" appears in Settings when the payment arrives.

Things to know:

- It only sees Apple Pay payments with cards in Wallet. Online card payments, TWINT and a
  physical card don't trigger it.
- Whether the merchant and the amount come through depends on the card issuer. Try one payment.
- "Open Tally to confirm" opens Safari, not the Home Screen app (iOS doesn't open links in web
  apps). Sign in and add your AI key in Safari as well, or use only "Review on Home".
- Your link carries a key that only lets the holder hand Tally payments to review. It can't read
  anything. "Make a new link" replaces it if it leaks; then paste the new one into the shortcut
  (Shortcuts → Log to Tally → the URL field).

## For whoever deploys Tally: publish the shortcut once

The "Add shortcut" button needs a shared iCloud link to the shortcut. Without one, Settings shows
the build steps instead, which also works but is slower. To publish the link, on an iPhone or a
Mac:

1. Shortcuts → **+** → name it exactly **Log to Tally** (`APPLE_PAY_SHORTCUT_NAME`).
2. **Get Contents of URL**
   - URL: tap it, then choose to make it an import question (below); any placeholder text will do.
   - Method: **POST** · Request Body: **JSON**
   - Fields (Text): `merchant` = *Shortcut Input › Merchant*, `amount` = *Shortcut Input ›
     Amount*. Optionally `card` = *Shortcut Input › Name* and `at` = *Current Date* (format: ISO 8601).
   - If the editor offers no Merchant or Amount on *Shortcut Input* (it only lists file properties
     when the shortcut is not built inside the automation), send one field instead:
     `text` = *Shortcut Input* (Type: Text). Tally keeps it as the merchant line, with no amount of
     its own, and the AI reads both out of it.
3. **Get Dictionary Value**: Value for `open_url` in *Contents of URL*.
4. **If** *Dictionary Value* **has any value** → **Open URLs** *Dictionary Value*.
5. Shortcut details (ⓘ) → **Set Up** (Import Questions) → add a question for the URL of step 2:
   "Paste your Tally link (Settings → Apple Pay copies it for you)". Leave the default empty.
6. Share → **Copy iCloud Link**, and put it in `APPLE_PAY_SHORTCUT_URL` in
   `src/shared/constants.ts`. Deploy.

When someone adds the shortcut from that link, iOS asks the import question, and they paste the
link Settings just copied. The automation can't be shared, so each person creates it once (the
second step in Settings).

## API

See docs/SPEC.md §3.11 and §6 (`/api/payments/*`).
