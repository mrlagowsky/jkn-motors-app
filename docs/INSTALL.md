# Production install (Windows server)

How to install JKN Motors **1.0** on the workshop's server computer, keep it running, back it up and move it to another machine. For a demo on a laptop use [DEMO.md](DEMO.md) instead — a live install never uses `DEMO_MODE` or demo data.

**What you end up with:** one computer runs PostgreSQL (the database), the app's web server and its worker (sends SMS/e-mails, reminders, video conversion, nightly backups). Everyone — customers on the internet and staff on the workshop Wi-Fi — opens the app at **one public `https://` address**. The admin sees whether everything works in **Więcej → Administracja → Stan systemu**.

Time: about 1–2 hours, most of it the HTTPS address (step 7).

---

## 0. Before you start

Have ready:

| What | Why |
|---|---|
| A Windows 10/11 or Windows Server computer that stays on, wired to the router | the server |
| Administrator access to it | installing software, the automatic start |
| A domain you control, e.g. `jknmotors.pl` (the app will live at e.g. `app.jknmotors.pl`) | the public https address [BRAK: confirm the name] |
| A free Cloudflare account, with the domain's DNS moved to Cloudflare (recommended), **or** router access to forward port 443 | HTTPS from the internet (step 7) |
| The mailbox that sends e-mails (SMTP server, user, password), e.g. `biuro@jknmotors.pl` | customer sign-in codes, invites, notifications |
| Optional today: an SMSAPI.pl account (API token, registered sender name) | SMS; without it customers with only a phone number can't sign in yet |
| A password manager (or a sealed envelope in the safe) | the `.env` secrets must survive the computer |

Decide two folders **outside** the app folder, ideally the backups on a second disk:

- `C:\JKN\dane\storage` — photos and videos
- `D:\JKN\kopie` — backups (or another disk/USB that stays connected)

## 1. Install the prerequisites

In PowerShell **as Administrator**:

```bash
winget install --id OpenJS.NodeJS.LTS -e
```
```bash
winget install --id PostgreSQL.PostgreSQL.16 -e
```
```bash
winget install --id Gyan.FFmpeg -e
```
```bash
winget install --id Git.Git -e
```

- **Node.js** must be version 24 or newer (`node -v`).
- **PostgreSQL 16**: the installer asks for a password for the `postgres` superuser — store it in the password manager. Keep port 5432 and the default locale.
- **FFmpeg** (optional, recommended): converts videos so they play on every phone. Note the path of `ffmpeg.exe` (`where.exe ffmpeg` in a new window).
- **Git** to get and update the code (or copy the folder from a USB stick).

Close and reopen PowerShell so the new programs are on `PATH`.

## 2. Create the database

Open **SQL Shell (psql)** from the Start menu (or `"C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres`), log in as `postgres` and run (choose your own strong password for `jkn`, store it):

```sql
CREATE ROLE jkn LOGIN PASSWORD 'choose-a-long-password';
CREATE DATABASE jkn OWNER jkn ENCODING 'UTF8' TEMPLATE template0;
```

`ENCODING 'UTF8'` is required (Polish letters); `npm run db:migrate` refuses any other encoding. Don't use `$` in the password (see step 4).

## 3. Get the code

```bash
git clone https://github.com/mrlagowsky/jkn-motors-app.git C:\JKN\aplikacja
```
```bash
cd C:\JKN\aplikacja
```
```bash
npm ci
```

`npm ci` may print warnings about install scripts of `esbuild` / `unrs-resolver` being blocked — they are harmless.

## 4. Configure `.env`

```bash
copy .env.example .env
```
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Open `.env` in Notepad and set at least:

```ini
NODE_ENV=production
DATABASE_URL=postgres://jkn:choose-a-long-password@localhost:5432/jkn
SESSION_SECRET=<the value printed above>
APP_URL=https://app.jknmotors.pl
TRUSTED_PROXY=cloudflare
STORAGE_DIR=C:\JKN\dane\storage
BACKUP_DIR=D:\JKN\kopie
PG_BIN_DIR=C:\Program Files\PostgreSQL\16\bin
FFMPEG_PATH=C:\path\to\ffmpeg.exe

EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.your-mail-host.pl
SMTP_PORT=587
SMTP_SECURE=off
SMTP_USER=biuro@jknmotors.pl
SMTP_PASSWORD=<mailbox password>
EMAIL_FROM=JKN Motors <biuro@jknmotors.pl>
```

and **delete the `TEST_DATABASE_URL` line** (tests wipe that database; the server refuses to look healthy while it is set).

- **`SESSION_SECRET` must never change.** It encrypts the staff 2FA secrets and signs every link. Copy the whole `.env` into the password manager now; a restore on another computer needs the same value (`npm run db:restore` checks it).
- Port 465 mailboxes: `SMTP_PORT=465` and `SMTP_SECURE=on`.
- SMS (when the SMSAPI account exists): `SMS_PROVIDER=smsapi`, `SMSAPI_TOKEN=<token from SMSAPI → API → Tokeny API>`. `SMSAPI_TEST=on` lets you try without sending or paying. The sender name is set in the app (Ustawienia → SMS) and must be registered in SMSAPI.
- Push notifications (optional): `npx web-push generate-vapid-keys`, then `PUSH_PROVIDER=webpush`, `VAPID_PUBLIC_KEY=…`, `VAPID_PRIVATE_KEY=…`. Never change these keys later (phones' subscriptions would break).
- No `$` in any value: the web server and the worker read `.env` with different parsers.

Everything else (opening hours, phone, NIP, prices, booking days) is entered later in the app, **Administracja → Ustawienia**.

## 5. Database, reference data, build

```bash
npm run db:migrate
```
```bash
npm run db:seed
```
```bash
npm run build
```

`db:migrate` creates the tables, checks the encoding and records this installation together with a fingerprint of `SESSION_SECRET`. `db:seed` adds the service catalogue and message templates (safe to run again; it never overwrites edits made in the app). **Never** run `db:seed:demo` here.

## 6. First start and the first admin

```bash
npm run serve
```

`serve` starts the web server and the worker, restarts either if it stops and writes logs to `logs\`. It refuses to start while `.env` has errors (it says which) or when `npm run db:migrate` is needed. Before HTTPS works (step 7) you can test with `npm run serve -- --force` and open `http://127.0.0.1:3000` **on the server itself**.

In a second PowerShell window in the same folder:

```bash
npm run admin:create -- --email kuba@jknmotors.pl --first Kuba --last Nazwisko
```

It prints an invite link (valid 7 days). Open it **on the owner's phone** once step 7 works (or on the server before that), set a password (12+ characters) and scan the 2FA QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).

Stop `serve` with **Ctrl+C** when you continue with step 7.

## 7. The public HTTPS address

The app must be reachable at `APP_URL` (https) from phones on the internet **and** on the workshop Wi-Fi. Staff opening `http://<server-ip>:3000` won't be able to sign in (the browser refuses secure cookies over http); the app redirects such requests to `APP_URL`.

### Recommended: Cloudflare Tunnel (no open ports, free certificate)

1. Move the domain's DNS to Cloudflare (Cloudflare dashboard → Add a site; then change the name servers at the registrar).
2. On the server, as Administrator:
   ```bash
   winget install --id Cloudflare.cloudflared -e
   ```
3. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** (Cloudflared) → name it `jkn` → copy the shown `cloudflared service install <token>` command and run it in an Administrator PowerShell (installs a Windows service that starts with Windows).
4. In the tunnel's **Public Hostname** tab add: subdomain `app`, domain `jknmotors.pl`, service type **HTTP**, URL **`localhost:3000`**.
5. In `.env`: `APP_URL=https://app.jknmotors.pl`, `TRUSTED_PROXY=cloudflare`, keep `BIND_HOST=127.0.0.1` (default).

Staff on the Wi-Fi use the same address (it goes through Cloudflare, so the workshop needs internet).

### Alternative: your own reverse proxy

A reverse proxy on this computer (e.g. Caddy with automatic Let's Encrypt certificates) listening on 443, forwarding to `127.0.0.1:3000`, with port 443 (and 80 for the certificate) forwarded on the router. Set `TRUSTED_PROXY=proxy`. For staff on the Wi-Fi the router must support NAT loopback, or add a local DNS entry pointing `app.jknmotors.pl` to the server's LAN address. The proxy must keep the `Host` header (or set `X-Forwarded-Host`), or every form fails with "Invalid Server Actions request".

## 8. Start automatically with Windows

In PowerShell **as Administrator**, in the app folder:

```bash
powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -Start
```

This registers the Task Scheduler task **JKN Motors** (runs `npm run serve` as SYSTEM one minute after boot, restarts on failure). Afterwards: `Stop-ScheduledTask "JKN Motors"` / `Start-ScheduledTask "JKN Motors"`; remove with `scripts\windows\uninstall-autostart.ps1`. Logs: `logs\web-YYYY-MM-DD.log`, `logs\worker-YYYY-MM-DD.log` (30 days).

Also in Windows: **Settings → System → Power** — never sleep; and set Windows Update active hours so restarts happen at night (the app comes back by itself).

## 9. Check that everything works

1. Sign in as the owner at `APP_URL/zespol/logowanie` from a phone.
2. **Więcej → Administracja → Stan systemu**: every section should be green. It tells you in plain Polish what to fix (worker not running, e-mail not connected, no backup yet, `.env` problems…). Use **Wyślij testowy e-mail** / **Wyślij testowy SMS** and **Zrób kopię teraz**.
3. `https://app.jknmotors.pl/api/health` answers `{"status":"ok",…}` — point a free uptime monitor (e.g. UptimeRobot) at it to get an e-mail if the server goes down.
4. **Administracja → Ustawienia**: fill in everything marked "do uzupełnienia" (phone, opening hours, legal data, privacy notice, labour rate, SMS sender…) and, to switch on online booking, the booking days. Data retention (deleting old media/anonymising) is off until you set it.
5. **Stanowiska**: check the bays. **Katalog** / **Szablony**: review texts.
6. **Zespół → Dodaj pracownika**: after the 2FA confirmation the app shows the employee's invite link with a QR code — send it or let them scan it. "Reset dostępu" on an employee gives a new link (forgotten password, lost phone).
7. Create the first customer (**+ → Nowy klient**) with your own phone/e-mail and go through the invite, sign-in and a test visit.

## 10. Backups

- The worker makes a backup **every night at 02:30** (`BACKUP_DAILY_AT`, or `off`) into `BACKUP_DIR` and keeps the newest 14 (`BACKUP_KEEP`). Stan systemu shows the last one; the staff home warns the admin when it is older than 2 days or failed.
- By hand: `npm run db:backup`.
- One file `jkn-backup-YYYY-MM-DD_HHmm.tar.gz` holds the whole database (including queued messages) and every photo/video, plus a manifest (program version, schema version, row counts, `SESSION_SECRET` fingerprint — never the secret).
- **Copy backups off the computer** regularly (a USB disk you take home, or a cloud folder): fire, theft or a dead disk take `BACKUP_DIR` with them. Backups contain personal data (RODO): keep them on encrypted storage (e.g. BitLocker).
- **Keep `.env` in the password manager** — a backup can't be restored without the same `SESSION_SECRET`.

## 11. Restore, or move to another computer

On the new (or repaired) computer:

1. Steps 1–4 (prerequisites, an **empty** database created as in step 2, code, `npm ci`) — with the **same `.env`** as before (adjust paths if the folders differ).
2. Copy the newest `jkn-backup-….tar.gz` to the computer and run:
   ```bash
   npm run db:restore -- D:\JKN\kopie\jkn-backup-2026-11-18_0230.tar.gz
   ```
   It unpacks, checks the `SESSION_SECRET` fingerprint (refuses on mismatch, with instructions), restores the database (also from Windows to Linux and back), copies the photos into `STORAGE_DIR`, migrates the schema to this program version and compares row counts with the manifest. If the database or `STORAGE_DIR` already holds data it stops; `--replace` replaces them (the current database is saved first as `jkn-before-restore-….dump`).
3. `npm run build`, then step 8 (autostart). If the address stays the same, point the tunnel (step 7) at the new computer.

Moving: stop the old server first (`Stop-ScheduledTask "JKN Motors"`), make a fresh `npm run db:backup`, restore that one — so no message is sent twice.

## 12. Updating to a new version

```bash
Stop-ScheduledTask "JKN Motors"
```
```bash
npm run db:backup
```
```bash
git pull
```
```bash
npm ci
```
```bash
npm run db:migrate
```
```bash
npm run db:seed
```
```bash
npm run build
```
```bash
Start-ScheduledTask "JKN Motors"
```

`db:migrate` refuses to run when the database is newer than the program (e.g. after restoring a newer backup) and tells you what to do. After an update, phones pick up the new version on the next visit.

## 13. Troubleshooting

| Problem | What to do |
|---|---|
| `npm run serve` stops with "Configuration errors" | Fix the listed `.env` lines (Stan systemu explains each in Polish). |
| "The database needs N migration(s)" | `npm run db:migrate`, then start again. |
| Staff bounce back to the sign-in screen | They opened the server by IP or http: use `APP_URL`. |
| "Invalid Server Actions request" on every form | The reverse proxy rewrites `Host`; keep it or set `X-Forwarded-Host`. |
| Stan systemu: "Proces w tle nie działa" | `Start-ScheduledTask "JKN Motors"`; read `logs\worker-*.log`. |
| Do kontaktu → Problemy: "Nie wysłano: ten kanał … nie jest podłączony" | E-mail/SMS not connected in `.env`; after fixing, restart the task. |
| Owner lost the 2FA phone or password | On the server: `npm run admin:reset -- --email owner@…`, open the printed link. |
| An employee lost access | Zespół → the employee → Reset dostępu. |
| "SESSION_SECRET does not match this database" | Put back the original `SESSION_SECRET` from the password manager. |
| Restore says the backup belongs to another `SESSION_SECRET` | Same; only if it is lost for good use `--force-key` (everyone sets up 2FA again, old links stop working). |
| Never run `npm test` or `npm run test:e2e` on the server | They wipe their database; they refuse unless its name ends in `_test`. |
