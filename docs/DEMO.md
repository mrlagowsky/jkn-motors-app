# Demo installation — try JKN Motors on your own computer

This guide sets up a complete, self-contained copy of the app on any Windows, macOS or Linux computer so that someone can try it as **admin**, **employee** and **customer**. It comes with a small working workshop already filled in (cars, visits, a quote waiting for the customer, a car ready to hand over, bookings, reminders, a question and an appointment request).

Nothing leaves the computer: SMS and e-mails are *not* sent. Every message the app "sends" — including sign-in codes — is stored and shown in **Więcej → Wysłane wiadomości (dev)**, and a helper command prints the codes you need.

About 20 minutes the first time. You need an internet connection for the installs.

---

## 1. Install the prerequisites

| What | Version | Why |
|---|---|---|
| Node.js | 24 LTS or newer | runs the app |
| PostgreSQL | 16 | the database |
| Git | any | to get the code (or copy the project folder) |

**Windows 10/11** — in PowerShell:

```powershell
winget install OpenJS.NodeJS.LTS
winget install PostgreSQL.PostgreSQL.16
winget install Git.Git
```

The PostgreSQL installer asks for a password for the `postgres` superuser — write it down. Close and reopen PowerShell afterwards so `node`, `npm` and `git` are found. If `psql` isn't found, use its full path: `& "C:\Program Files\PostgreSQL\16\bin\psql.exe"`.

**macOS** (Homebrew):

```bash
brew install node postgresql@16 git
brew services start postgresql@16
```

**Ubuntu / Debian:** install Node.js 24 from [nodejs.org](https://nodejs.org) (or `nvm`), then `sudo apt install postgresql-16 git`.

**Alternative for PostgreSQL — Docker** (any system): `docker run --name jkn-db -e POSTGRES_PASSWORD=postgres -p 5432:5432 -d postgres:16`

Optional: **FFmpeg** (`winget install Gyan.FFmpeg` / `brew install ffmpeg`) converts uploaded videos so they play on every phone. Without it videos are kept as uploaded.

## 2. Get the code

```bash
git clone <repository URL> jkn-motors-app
cd jkn-motors-app
```

Or copy the project folder from another computer — without `node_modules`, `.next`, `storage` and `.env`.

## 3. Create the database

Open `psql` as the `postgres` superuser (`psql -U postgres`; with Docker: `docker exec -it jkn-db psql -U postgres`) and run:

```sql
CREATE ROLE jkn LOGIN PASSWORD 'jkn-demo-db';
CREATE DATABASE jkn_demo OWNER jkn;
\q
```

The app adds the extensions it needs (`pg_trgm`, `unaccent`) itself; they ship with every standard PostgreSQL 16 installer and the Docker image.

## 4. Configure

Copy the example settings file:

```bash
cp .env.example .env
```

(Windows PowerShell: `Copy-Item .env.example .env`.) Open `.env` in a text editor and set:

```ini
DATABASE_URL=postgres://jkn:jkn-demo-db@localhost:5432/jkn_demo
SESSION_SECRET=<paste a random value — see below>
APP_URL=http://localhost:3000
DEMO_MODE=on
DEMO_STAFF_PASSWORD=<choose a password for the demo team, at least 12 characters>
PASSWORD_BREACH_CHECK=off
```

- `SESSION_SECRET`: generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
- `DEMO_MODE=on` keeps the message outbox available in the fast production build. **Never set it on a live system.**
- `DEMO_STAFF_PASSWORD` is the shared password of the three demo employees. If you leave it out, the setup generates one and writes it into `.env`.
- `TEST_DATABASE_URL` is only needed to run the automated tests; leave the example value.

## 5. Install, fill in the demo, build and start

```bash
npm ci
npm run demo:setup
npm run build
npm run demo:start
```

- `demo:setup` creates the tables, loads the service catalogue and message templates, and builds the demo workshop. It ends with `✓ demo workshop: 4 cars, …`.
- `build` takes a minute or two. `demo:start` runs the app **and** the background worker (which delivers messages, runs reminders and expires quotes). Keep this window open; stop with Ctrl+C.

Open **http://localhost:3000** in Chrome, Edge, Safari or Firefox. The app is designed for phones: in a desktop browser, narrow the window or use the device toolbar (F12 → phone icon) for the intended look.

## 6. Sign in

Open a **second** terminal in the project folder for the sign-in codes.

### Team (admin and employees) — `http://localhost:3000/zespol/logowanie`

| Person | E-mail | Role |
|---|---|---|
| Kuba | `kuba@demo.jkn.test` | **admin** (owner) — everything, including Administracja |
| Bartek | `bartek@demo.jkn.test` | employee with every permission (workshop manager) |
| Krzysztof | `krzysztof@demo.jkn.test` | employee with the default permissions (experienced mechanic) |
| Asystent | `asystent@demo.jkn.test` | assistant — no costs and no final quality check (an experienced person checks his work) |

Password: `DEMO_STAFF_PASSWORD` from `.env`. The second step asks for a 2FA code (in real use it comes from an authenticator app):

```bash
npm run demo:code -- kuba@demo.jkn.test
```

The code changes every 30 seconds — use a fresh one.

### Customers — `http://localhost:3000/logowanie`

| Customer | Sign in with | What's waiting |
|---|---|---|
| Marcin | `600 000 101` or `marcin@demo.jkn.test` | Porsche 911 in diagnosis — **a quote to accept**; last spring's service in the history; a booking in three weeks |
| Ola | `600 000 102` or `ola@demo.jkn.test` | Ford Mustang (US car, miles) in repair — a progress update and **extra work to approve**; made road-legal in September |
| Tomasz | `600 000 103` (no e-mail) | Mazda MX-5 renovation **finished, ready to hand over**; the timing belt in October; an appointment request sent |
| Ewa | `600 000 104` or `ewa@demo.jkn.test` | BMW M3 **booked online** for the first free date (hour not known yet); air conditioning in August; a reminder due |

Tap **Wyślij kod**, then get the code:

```bash
npm run demo:code -- 600000101
```

(or, signed in as staff: **Więcej → Wysłane wiadomości (dev)**).

**Tip:** to be staff and customer at the same time, use two browsers, or a normal and a private window — each keeps its own sign-in.

## 7. A 15-minute tour

0. **Staff Kuba** → **W warsztacie**: what's being worked on (*W pracy*), what's waiting on the premises and why (*Czekają na placu*), and every planned arrival with the job (*Zaplanowane przyjazdy*). Switch **↑ Najwcześniej / ↓ Najpóźniej** to order everything by the date of arrival.
1. **Customer Marcin** → his Porsche → "Wycena czeka na Twoją decyzję" → read it → **Akceptuję**.
2. **Staff Kuba** → Szukaj → Porsche → the visit is now "Naprawa w toku"; the approval card says it was accepted in the app (rule R1). Tab **Aktualności** → write an update, add a photo → Marcin sees it on his visit and in Wiadomości.
3. **Customer Ola** → her Mustang → "Wycena dodatkowa" → accept or reject (a rejection lands with the team in Do kontaktu → Prośby). Until she decides, the car can't go to the quality check.
4. Once Ola has decided: **Staff Asystent** → W warsztacie → Ola's Mustang → Status → **Kontrola jakości** → tab Kontrola: the final check is for an experienced person (rule R4), so he can't do it. **Krzysztof** can — even though he replaced the spark plugs himself; the car becomes "Prace zakończone" (ready for pickup, not handed over yet).
5. **Staff** → Tomasz's MX-5 ("Prace zakończone") → Kontrola → **Wydanie auta**: mileage out, replaced parts shown (rule R6) → "Auto oddane klientowi". Tomasz gets a thank-you message.
6. **Customer Ewa** → Terminy → her booking (no hour yet: "w godzinach 8:00–18:00") → **Zmień termin** to pick a day and an hour, or **Odwołaj**; **Umów wizytę** → tick what the car needs (several at once) → a free day → the hour, or "Jeszcze nie wiem — w godzinach 8:00–18:00".
7. **Staff** → W warsztacie → **Terminarz** → Ewa's booking → **Przyjmij auto** (the visit starts from the booking).
8. **Staff** → W warsztacie → **Archiwum**: every car handed over, newest or oldest first, by month; search for "Mustang" or a plate.
9. **Staff** → Do kontaktu → Prośby: confirm Tomasz's date, answer Ola's question; Telefony: the call list.
10. **Admin Kuba** → Więcej → Administracja: Ustawienia (business data, reminders, booking days, hours and how long each service holds a bay, quote validity), Stanowiska, Zespół (invite an employee, permissions such as "Kontrola jakości"), Katalog, Szablony wiadomości, Kampanie (create one, send a test), Raporty, Dziennik zmian.

Other things to try: **+ → Nowy klient** (a new customer gets an invite — open it from the outbox to activate the account), **+ → Szybkie zdjęcie**, an SMS to a customer from the car page, a recommendation, a manual reminder, a backfilled past visit.

## 8. Try it on a phone (same Wi-Fi)

1. Find the computer's local address (Windows: `ipconfig` → IPv4, e.g. `192.168.1.20`; macOS: System Settings → Wi-Fi → Details).
2. In `.env` set `APP_URL=http://192.168.1.20:3000` (links in messages then work from the phone) and restart `npm run demo:start`.
3. On the phone open `http://192.168.1.20:3000`. On Windows, allow Node.js through the firewall on private networks when asked.

Over plain `http` on a local network, browsers don't allow the camera inside web pages, so the VIN scanner and in-app video recording are unavailable (choosing a photo or video from the gallery works), and "install as app" and push notifications need HTTPS. For a full phone experience put the demo behind HTTPS (for example a tunnel such as Cloudflare Tunnel) and set `APP_URL` to that `https://` address.

## 9. Good to know

- **Dates are relative to the day of setup.** The waiting quote is valid for 7 days and bookings are spread over the next weeks. To refresh everything: `npm run db:demo:remove`, then `npm run db:seed:demo`.
- **Booking days** (Mon–Fri) are set for the demo only — the real weekdays are an open question for the owner. Cars are taken 8:00–18:00 (the owner's hours). Change them in Ustawienia → Rezerwacje online.
- Business facts the owner hasn't supplied yet (phone, opening hours, NIP, labour rate, SMS price) show as **"do uzupełnienia"** in Ustawienia. That is intentional.
- **Ewa's booking** takes the first free drop-off at least 24 hours ahead; the "Dziś przyjazdy" tile counts it on that day, and the reminder SMS goes out at 10:00 the day before.
- The demo's **cars in the workshop don't take bays** in the Terminarz — only bookings do (see `docs/assumptions.md`, A-61).
- To start completely from scratch, drop and recreate the database (step 3), then `npm run demo:setup` again.

## 10. Updating to a newer version

```bash
git pull
npm ci
npm run db:migrate
npm run db:seed
npm run build
npm run demo:start
```

`db:seed` adds new message templates and catalogue entries and brings built-in texts nobody has edited up to date, without touching edits made in the app (not even a changed title). To get the newest demo data as well (new accounts, history), refresh it before `npm run build`:

```bash
npm run db:demo:remove
npm run db:seed:demo
```

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| `Invalid environment: SESSION_SECRET…` | Set `SESSION_SECRET` in `.env` (step 4). |
| `password authentication failed for user "jkn"` | The password in `DATABASE_URL` must match the one in `CREATE ROLE`. |
| `port 3000 is already in use` | Close the other program, or run `npx next start -p 3001` plus `npm run worker` in two windows and use port 3001 in `APP_URL`. |
| 2FA code rejected | Codes last 30 seconds — run `demo:code` again and type it straight away. |
| "No sign-in code sent … yet" | Tap **Wyślij kod** on the sign-in screen first, then run `demo:code`. |
| Messages never arrive in the outbox | The worker isn't running — use `npm run demo:start`, not `npm start`. |
| Changes to `.env` have no effect | Restart `demo:start`. |
| An old screen after an update | Reload; if it persists, unregister the service worker (DevTools → Application → Service workers). |
| Wiadomości (dev) missing in Więcej | `DEMO_MODE=on` is not set in `.env`. |
