# NudgePay

**Get paid faster, without the awkward emails.**

NudgePay is a lightweight invoice-chasing tool for freelancers and small businesses. Track what you're owed, and let NudgePay tell you *who* to nudge, *when*, and *in what tone* - then write the email for you.

> Status: working prototype (v0.1). Zero runtime dependencies, runs on a laptop, costs nothing to host.

## Features

**Core**
- Accounts: sign up, log in/out, change password, delete account (all your data goes with it)
- Clients and invoices with full create / edit / delete, mark paid / reopen
- Dashboard: outstanding, overdue, collected in the last 30 days, average days-to-get-paid
- CSV import and export

**The bits that make it different**
- **Escalating reminder writer** - gentle -> friendly -> firm -> final notice, auto-picked from how late the invoice is. Editable before sending. Includes your payment instructions and accrued late fees.
- **Client reliability score (0-100)** - learned from each client's real payment history.
- **Cash-flow forecast** - predicts *when* money will land over the next 8 weeks using each client's typical lateness, not just the due date.
- **Today's chase list** - overdue/due-soon invoices ranked by amount x lateness; anyone you nudged in the last 3 days is skipped so you never nag.
- **Client pay page** (`/p/<token>`) - a no-login link you can send. Clients can click "I've paid"; you see a "Client says paid" badge and confirm it.
- **Late-fee calculator** - set a monthly % and the accrued fee shows up everywhere (and in firm/final emails).
- **Sample data** - one click loads a realistic account so you can explore.

NudgePay never emails your clients on its own: you copy the draft or open it in your mail app, then log it as sent.

## Run it

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`; no `npm install` needed).

```bash
git clone <this repo> && cd nudgepay
npm start            # http://localhost:3000
npm test             # 13 API tests
```

Environment variables: `PORT` (3000), `HOST` (127.0.0.1; use 0.0.0.0 to expose), `DB_PATH` (data/nudgepay.db), `COOKIE_SECURE=1` (force Secure cookies behind HTTPS), `NUDGEPAY_TODAY=YYYY-MM-DD` (pin "today" for demos).

## How it's built

| Layer | Choice |
|---|---|
| Server | Plain `node:http`, tiny router (`src/app.js`) |
| Database | SQLite via `node:sqlite` (`src/db.js`) |
| Front end | Vanilla JS single-page app, no build step (`public/`) |
| Tests | `node:test` against a real in-memory server (`test/`) |
| CI | GitHub Actions runs the tests on every push |

```
server.js            entry point
src/app.js           routes, validation, request pipeline
src/auth.js          scrypt password hashing, sessions, rate limiter
src/insights.js      lateness, late fees, reliability score, forecast, chase list
src/reminders.js     the four reminder tones
src/csv.js, demo.js  import/export, sample data
public/              the app UI + client pay page
```

## Security notes

- Passwords: scrypt with a per-user salt; login timing is equalised for unknown emails; login/sign-up are rate-limited.
- Sessions: random 256-bit tokens, only the SHA-256 hash is stored; `HttpOnly`, `SameSite=Lax` cookies.
- CSRF: state-changing requests must be `application/json` and, if an `Origin` header is sent, it must match the host.
- Every query is scoped to the logged-in user (tested); all output is HTML-escaped; strict CSP; CSV export neutralises spreadsheet formulas.
- Before going public: serve over HTTPS, and swap the in-memory rate limiter for a shared store if you run more than one instance.

## Roadmap ideas

- Send reminders directly (Resend / Postmark / SMTP) and schedule automatic follow-ups
- "Pay now" button on the pay page (Stripe / PayID) and auto mark-as-paid via webhook
- Xero / QuickBooks / MYOB import
- SMS reminders, multi-currency, PDF invoices, team accounts
- Email verification and password reset

## License

MIT
