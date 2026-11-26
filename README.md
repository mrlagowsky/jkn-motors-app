# JKN Motors — aplikacja serwisowa

Mobile-first web app (installable PWA) for **JKN Motors, Advanced Automotive Center**: a digital service book for every car, reminders, progress photos and messages for customers, and a staff app for the team's own phones.

- **Specs:** [`docs/spec/build-specification.pdf`](docs/spec/build-specification.pdf) (scope, roles, screens, phases; plain-text copy in `build-specification.txt`) and the business package [`docs/spec/SPEC.md`](docs/spec/SPEC.md) with `data/` and `brand/`. When they disagree, see build spec §1.
- **Status:** version **1.1.0**. Phases 0–3 built (foundation, digital service book, reminders and engagement, online quotes and booking); 1.0 live on the workshop's server at `https://jknmotorsapp.com` since November 2026; 1.1.0 (the owner's feedback of 26.11.2026: zlecenia numbered N/RRRR, several pozycje at once, the workshop view for mechanics, car owners, per-car intervals, the mileage question) — see [`docs/progress.md`](docs/progress.md) and the Polish release notes [`docs/releases/1.1.0.md`](docs/releases/1.1.0.md).
- **Try it:** [`docs/DEMO.md`](docs/DEMO.md) — a demo installation on any computer, with a ready workshop to use as admin, employee and customer.
- **Decisions:** [`docs/assumptions.md`](docs/assumptions.md) · **Owner questions:** [`docs/open-questions.md`](docs/open-questions.md)

UI language is Polish (pl-PL); code, comments and docs are English (the release notes for the owner are Polish). Terms: a **zlecenie** is one stay of a car from check-in to handover (`visits` in code and `/wizyty/…` in URLs), its lines are **pozycje** (`service_items`), and a **wizyta** is a booking (A-72).

## Stack

| Layer | Choice |
|---|---|
| App | Next.js 16 (App Router, server actions), React 19, TypeScript, Tailwind CSS 4 mapped to brand tokens |
| i18n | next-intl, all strings in `messages/pl.json` |
| Database | PostgreSQL 16 + Drizzle ORM; `pg_trgm`, `unaccent`; migrations in `drizzle/` |
| Jobs | pg-boss (queue inside PostgreSQL) in a separate worker process |
| Auth | Own session layer: customers passwordless (6-digit code / magic link), staff password + mandatory TOTP |
| Messaging | `SmsProvider` / `EmailProvider` / `PushProvider` interfaces; SMTP and SMSAPI.pl providers, `fake` ones in development |
| Tests | Vitest (unit + integration against a real test DB), Playwright (end-to-end, phone viewport) |

## Prerequisites

- Node.js 24+
- PostgreSQL 16 with the contrib extensions (`pg_trgm`, `unaccent` ship with standard installers and the `postgres:16` image)
- Optional: FFmpeg (for video transcoding to MP4 + HLS and posters; set `FFMPEG_PATH` if it isn't on `PATH`). Without it videos are stored and played as uploaded.

## Setup

```bash
npm install
cp .env.example .env        # then fill in DATABASE_URL, TEST_DATABASE_URL, SESSION_SECRET
npm run db:migrate          # schema + job queue tables
npm run db:migrate:test     # same for the test database
npm run db:seed             # service categories, catalogue, message templates
npm run db:seed:demo        # optional: demo team and customers (removable)
```

Create the two databases first, owned by the app role, e.g.:

```sql
CREATE ROLE jkn LOGIN PASSWORD '…';
CREATE DATABASE jkn_dev OWNER jkn;
CREATE DATABASE jkn_test OWNER jkn;
```

## Run

```bash
npm run dev
```

Starts the web app on http://localhost:3000 **and** the worker (which sends every SMS/e-mail/push, runs the reminder engine after each change and daily at the configured time, sends campaigns spread over the day, and runs the nightly retention job). With the `fake` providers nothing leaves the machine: messages are stored in `outbound_messages` and shown to staff at **Więcej → Wysłane wiadomości (dev)**.

In development the service worker is registered as `/sw.js?dev=1` and doesn't cache build assets. If a browser still shows an old screen after an edit, it may hold a worker from before that change: unregister it once (DevTools → Application → Service workers).

Demo accounts (after `db:seed:demo`), all on the reserved `.test` domain:

| Who | Sign in |
|---|---|
| Kuba (admin), Bartek, Krzysztof, Asystent | `/zespol/logowanie`, e-mail `kuba@demo.jkn.test` etc., password = `DEMO_STAFF_PASSWORD` from `.env`, 2FA code from `npm run demo:code -- kuba@demo.jkn.test` |
| Customers Marcin, Ola, Tomasz, Ewa | `/logowanie`, `marcin@demo.jkn.test` or `600 000 101` (…104); the code from `npm run demo:code -- 600000101` or the dev outbox |

The demo seed also builds a small workshop (cars, visits, a waiting quote, a car ready to hand over, bookings) — see [`docs/DEMO.md`](docs/DEMO.md) for what is where.

Remove all demo data: `npm run db:demo:remove`.

### First real admin (fresh database)

```bash
npm run admin:create -- --email owner@example.pl --first Kuba
```

Sends a staff invite (and prints the link). The admin sets a password (≥ 12 characters, checked against known breaches) and enables 2FA; then adds the team in **Więcej → Administracja → Zespół**.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | web + worker with reload |
| `npm run build` / `npm start` | production build / server |
| `npm run worker` | the background worker (run as its own process in production) |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |
| `npm test` | unit + integration tests (uses `TEST_DATABASE_URL`, wipes it) |
| `npm run test:e2e` | Playwright scenarios on a phone viewport (starts its own server on :3100 against the test DB) |
| `npm run db:generate` | new migration from schema changes in `src/server/db/schema` |
| `npm run db:migrate` | apply migrations + job queue schema |
| `npm run db:seed[:demo]`, `db:demo:remove` | seed data |
| `npm run admin:create` | bootstrap the first admin (or `--role employee`) |
| `npm run admin:reset -- --email <e-mail>` | new password + 2FA link for a locked-out staff member |
| `npm run serve` | production: web + worker, restarted when they stop, maintenance page meanwhile, logs in `logs/` |
| `npm run control -- status\|restart\|maintenance on/off\|wait-ready` | talk to the running supervisor (docs/INSTALL.md §8) |
| `npm run db:backup` / `npm run db:restore -- <file>` | backup / restore of the database and media |
| `npm run db:check` | schema and migrations agree (also in CI) |
| `npm run dev:totp -- <email>` | current 2FA code for a seeded staff account (disabled in production) |
| `npm run demo:setup` | migrations + reference data + demo workshop (demo installations, [`docs/DEMO.md`](docs/DEMO.md)) |
| `npm run demo:start` | production server + worker together (after `npm run build`) |
| `npm run demo:code -- <email or phone>` | a demo staff member's 2FA code, or a customer's latest sign-in code |

## Project layout

```
src/
  app/                  routes (Polish URLs); route groups:
    (public)/           sign-in, activation, staff invite and 2FA screens
    (customer)/         Garaż (car, visit) · Terminy · Wiadomości · Konto, Umów wizytę, events, campaign pages
    (staff)/            Szukaj · Zadania (workshop view) · Przyjmij auto (/przyjecie) · Nowy klient ·
                        klienci/pojazdy/wizyty (zlecenia) · W warsztacie (+ Terminarz) · Do kontaktu · Więcej,
                        admin: Zespół, Ustawienia, Stanowiska, Katalog, Szablony, Kampanie, Klienci, Raporty, Audyt,
                        Panel techniczny (Stan, Kopie zapasowe)
    s/[token]           short links from SMS/e-mail (read-only view, RSVP or opt-out when signed out)
    api/upload, api/m   resumable uploads (tus) and signed media; api/o: e-mail open pixel
  components/           brand (logo, speed lines, curtain), ui, nav, pwa
  i18n/                 next-intl request config (pl, Europe/Warsaw)
  lib/                  client-safe helpers: formats, phones/NIP, VIN, money, SMS length rules,
                        placeholders + template checks, offline upload queue
  proxy.ts              CSP nonce, security headers, optimistic auth redirects
  server/               everything that touches the database — the rules live here
    auth/               sessions, tokens, customer + staff flows, TOTP, passwords, rate limits
    authz/              roles, capabilities, Actor checks, workshop-view privacy (first names only)
    settings/           typed admin settings ([BRAK] = null, never invented)
    visits/             zlecenia: check-in, numbering N/RRRR, statuses, rules R1–R8 (rules.ts), pozycje (items.ts), updates, queries
    reminders/          reminder rows and the engine (states, mileage projection, steps, caps)
    quotes/             online quotes: send, decide (app / phone), withdraw, expire
    booking/            bay capacity bookings, Terminarz queries, closures, bays, visit-date messages
    requests/           appointment requests, questions, call list and outcomes
    campaigns/ events/  audience, rendering, sending, opt-out; RSVP, waitlist, guest list
    reports/ rodo/      admin reports; export, anonymisation, retention
    vehicles/ customers/ search/ catalog/
    media/              tus uploads, private storage, signed URLs, image/video processing
    notify/             customer notifications, preferences, short links, web push
    messaging/          templates (+ admin editing), outbound queue, one-to-one SMS, providers, delivery
    consents/ staff/ audit/ jobs/ db/
  worker/               pg-boss worker process
messages/pl.json        all UI strings
drizzle/                SQL migrations (incl. append-only triggers)
docs/                   spec package, assumptions, open questions, progress
tests/                  unit/, integration/, e2e/
```

**Where rules are enforced:** domain services in `src/server/**` take an `Actor` and check role, capability, ownership and step-up 2FA themselves; pages and server actions call them. Hiding a button is never the only protection. Consents and the audit log are append-only at the database level (triggers).

## Production

**[`docs/INSTALL.md`](docs/INSTALL.md)** — installing on the workshop's Windows server (`scripts/windows/setup.ps1`): database, `.env`, first admin, HTTPS (Cloudflare Tunnel to `http://127.0.0.1:3000`), automatic start, backups, restore / moving to another computer, updates with `scripts/windows/update-app.ps1`, troubleshooting.

- `npm run serve` runs the web server and the worker together (restarts them, shows the maintenance page meanwhile, logs to `logs/`); the Task Scheduler task "JKN Motors" starts it with Windows.
- `npm run db:backup` / `npm run db:restore` — one `.tar.gz` with the database and all media; the worker makes one every night. Restoring needs the same `SESSION_SECRET` (checked).
- **Więcej → Administracja → Panel techniczny**: tab *Stan* shows the worker, message delivery, backups, database, disk and configuration; tab *Kopie zapasowe* sets the backup folders. `/api/health` is for uptime monitors.
- Secrets only in `.env` (`DATABASE_URL`, `SESSION_SECRET`, SMTP/SMSAPI, VAPID); business facts in **Administracja → Ustawienia**. `APP_URL` must be the public `https://` URL.
- Extending the app safely: [`docs/EXTENDING.md`](docs/EXTENDING.md).

CI (`.github/workflows/ci.yml`) runs the production dependency audit, migrations, typecheck, lint, all tests and the build on every push and pull request.
