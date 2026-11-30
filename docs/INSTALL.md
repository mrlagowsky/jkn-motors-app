# Production install (Windows 11 server)

How to install JKN Motors on the workshop's server PC (Windows 11), keep it running through restarts and Windows Update, back it up, update it and move it to another machine. For a demo on a laptop use [DEMO.md](DEMO.md) instead — a live install never uses `DEMO_MODE` or demo data.

**What you end up with:** one computer runs PostgreSQL (the database), the app's web server and its worker (sends SMS/e-mails, reminders, video conversion, nightly backups). Everyone — customers on the internet and staff on the workshop Wi-Fi — opens the app at **one public `https://` address**. While the app restarts or is being updated, visitors see a page in Polish and English, "Trwa aktualizacja / We're updating", instead of an error ([§8](#the-maintenance-page)). The admin sees whether everything works, and sets up the backups, in **Więcej → Administracja → Panel techniczny**.

**Two ways to install:**

- **The setup script (recommended):** [Quick install](#quick-install-the-setup-script). One command installs the programs, the database and the app, registers the automatic start and puts the restart and status shortcuts on the desktop. Afterwards you set up the HTTPS address (§7) and e-mail/SMS (§4), then run the checks (§9).
- **By hand:** steps 1–8. They describe step by step what the script does, and they are the fallback when one of its steps fails.

Time: plan an hour or two. Most of it is the HTTPS address (step 7) and waiting for downloads.

---

## 0. Before you start

Have ready:

| What | Why |
|---|---|
| A Windows 11 (or Windows 10 / Windows Server) computer that stays on, wired to the router | the server |
| Administrator access to it | installing software, the automatic start, the restart shortcut |
| A domain you control, e.g. `jknmotors.pl` (the app will live at e.g. `app.jknmotors.pl`) | the public https address [BRAK: confirm the name, Q45] |
| A free Cloudflare account, with the domain's DNS moved to Cloudflare (recommended), **or** router access to forward port 443 | HTTPS from the internet (step 7) |
| The mailbox that sends e-mails (SMTP server, user, password), e.g. `biuro@jknmotors.pl` | customer sign-in codes, invites, notifications |
| Optional today: an SMSAPI.pl account (API token, registered sender name) | SMS; without it customers with only a phone number can't sign in yet |
| A password manager (or a sealed envelope in the safe) | the `.env` secrets must survive the computer |
| Recommended: a second disk, a USB disk or a NAS share | the second backup copy, "Kopia dodatkowa" ([§10](#10-backups)) [Q50] |

Data lives in folders **outside** the app folder. The script picks these by itself; by hand, create them:

- `C:\JKN\dane\storage`: photos and videos
- `D:\JKN\kopie`: backups (a second fixed disk; without one the script uses `C:\JKN\kopie` and warns)

## Quick install: the setup script

`scripts\windows\setup.ps1` does steps 1–6 and 8 of this guide, with messages in Polish. Running it again is safe: every step that is already done is skipped. Nothing about it has been timed on the workshop PC yet. Expect roughly 15–40 minutes on a fresh PC, mostly downloads, `npm ci` and the build, and a few minutes for a re-run.

### Run it

Open **PowerShell as Administrator** (Start → type `PowerShell` → **Uruchom jako administrator**).

**On a fresh PC (recommended):** install Git, get the code with it, run the script.

```powershell
winget install --id Git.Git -e
```

Close that window and open a new PowerShell as Administrator, so that `git` is found. Then get the **release branch**:

```powershell
git clone --branch feature-builder https://github.com/mrlagowsky/jkn-motors-app.git C:\JKN\aplikacja
```

The app is on `feature-builder` for now; `main` on GitHub holds only the empty first commit ("Initial commit"), so a plain `git clone` would get no app [Q57]. Once the developer has moved `main` to the release ([§12](#which-branch-the-server-follows)), clone `main` instead (`--branch main`, or no `--branch`).
```powershell
cd C:\JKN\aplikacja
```
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1 -AppUrl https://app.jknmotors.pl -AdminEmail kuba@jknmotors.pl -AdminName Kuba -InstallFfmpeg -InstallCloudflared -ConfigurePower
```

Other ways to start:

- **Only `setup.ps1` downloaded** (e.g. from GitHub: the file → "Download raw file"): it installs Git, clones the repository into an empty (or new) folder and continues with the cloned copy of itself. It clones `-Branch` (default `main`): give the release branch, `feature-builder`, until `main` holds the release (see above). This way needs a PowerShell that is already running as Administrator:
  ```powershell
  powershell -ExecutionPolicy Bypass -File setup.ps1 -AppDir C:\JKN\aplikacja -Branch feature-builder -AppUrl https://app.jknmotors.pl
  ```
- **Folder copied from a USB stick** to `C:\JKN\aplikacja`, without `node_modules` and `.next`: run the script from it as above. Bring a `.env` only when you are moving an existing install ([§11](#11-restore-or-move-to-another-computer)). Without its `.git` folder, `update-app.ps1` can't update it later; prefer `git clone`.
- **Try it first:** add `-DryRun`. It prints every step it would take and changes nothing.

If the repository is private, `git clone` (and every update) asks you to sign in to GitHub [Q57].

### What it asks

- Windows asks for administrator rights (UAC) when the script wasn't started as Administrator.
- The public address, if you gave no `-AppUrl` and there is no `.env` yet.
- Whether to install FFmpeg and cloudflared (Enter = yes), unless `-InstallFfmpeg` / `-InstallCloudflared` were given.
- Only when PostgreSQL was installed earlier (not by the script) and the app can't log in to its database yet: the password of the `postgres` superuser (three tries; or pass `-PostgresPassword`). If a `jkn` database user already exists with another password, whether to set it to the one in `.env`.
- When the database has no administrator yet: the owner's e-mail, first name and last name (Enter skips; create the account later with `npm run admin:create`, §6).
- At the end, Enter to close the window (`-NoPause` skips it).

With `-Unattended` it asks nothing and stops when `-AppUrl` is missing.

### What it does

| Step | What | By hand |
|---|---|---|
| 1 | Checks Windows and administrator rights; shows the folders it will use | — |
| 2 | Installs with winget what is missing: Node.js LTS (24 or newer), PostgreSQL 16 (without questions; its `postgres` password is random, changed again right after the install and saved in `C:\JKN\dane\jkn-hasla.txt`, readable by Administrators only), Git; FFmpeg and cloudflared when asked. With `-CloudflareTunnelToken <token>` it also installs the tunnel's Windows service | §1, §7 |
| 3 | App folder: only Administrators and SYSTEM may write, Users may read (the server task runs as SYSTEM, so whoever can change these files controls the server). `logs\`: Administrators and SYSTEM only. Skipped, with a warning, when the app folder is inside a user profile | — |
| 4 | Creates the photo and backup folders, readable by Administrators and SYSTEM only (personal data) | §0 |
| 5 | `npm ci` | §3 |
| 6 | Writes `.env` when it is missing: `NODE_ENV=production`, `DATABASE_URL` with a new random password, `SESSION_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `APP_URL`, `TRUSTED_PROXY=cloudflare`, `BIND_HOST`/`PORT`/`WEB_INTERNAL_PORT`, the folders, `PG_BIN_DIR`, `FFMPEG_PATH`, and push notifications on (`PUSH_PROVIDER=webpush` with newly generated VAPID keys). E-mail and SMS stay `fake`. In an existing `.env` no value is ever changed: missing or wrong values are listed instead. The one exception: a missing `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is appended at the end (then update the password manager's copy) | §4 |
| 7 | Creates the database user and the database `jkn` (UTF8), only when the app can't log in with `DATABASE_URL`. The SQL goes to `psql` through its input, so no password appears on a command line | §2 |
| 8 | `npm run db:migrate`, `npm run db:seed` | §5 |
| 9 | `npm run build`, skipped when the build already matches the code (`-Rebuild` forces it) | §5 |
| 10 | The first administrator: `npm run admin:create`; the invite link is shown on screen (not in the log) | §6 |
| 11 | The Task Scheduler task **JKN Motors** (automatic start) | §8 |
| 12 | Desktop shortcuts for all users: **JKN Motors - restart serwera**, **JKN Motors - stan serwera**, **JKN Motors - aplikacja** | §8 |
| 13 | With `-ConfigurePower`: never sleep or hibernate on mains power. Always prints the Windows Update and BIOS advice | §8 |
| 14 | Starts the task, waits up to 180 s until the app answers and up to 60 s for the worker, prints a summary | §6 |

Log: `logs\setup-YYYY-MM-DD_HHmmss.log` in the app folder, never with passwords (kept 90 days).

### Afterwards

1. **Copy the whole `.env`** and, if it exists, `C:\JKN\dane\jkn-hasla.txt` into the password manager. Then you can delete `jkn-hasla.txt`.
2. **HTTPS address**: §7. If you passed `-CloudflareTunnelToken`, the tunnel service is already installed; you still add the public hostname (§7, step 4).
3. **E-mail and SMS**: §4. Edit `.env` with Notepad started as administrator, then double-click **JKN Motors - restart serwera**.
4. Open the administrator's invite link on the owner's phone once the https address works (§6).
5. **Checks**: §9. **Backups, the second copy above all**: §10.

### Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `-AppUrl` | asked | the public https address (`APP_URL`) |
| `-AppDir` | the folder the script is in; `C:\JKN\aplikacja` when run on its own | the app folder (cloned there when empty) |
| `-RepoUrl`, `-Branch` | this repository, `main` | what to clone into an empty folder; `-Branch feature-builder` until `main` holds the release [Q57] |
| `-DataDir` | `C:\JKN\dane` | photos go to `<DataDir>\storage`, generated passwords to `<DataDir>\jkn-hasla.txt` |
| `-StorageDir`, `-BackupDir` | see above | override the photo / backup folders |
| `-PgBinDir`, `-PgPort` | `C:\Program Files\PostgreSQL\16\bin`, `5432` | PostgreSQL |
| `-DbName`, `-DbUser` | `jkn`, `jkn` | the app's database and user |
| `-PostgresPassword` | asked when needed | the `postgres` password of a PostgreSQL installed earlier |
| `-TrustedProxy` | `cloudflare` | `cloudflare`, `proxy` or `none` (§7) |
| `-Port`, `-InternalPort`, `-BindHost` | `3000`, `3001`, `127.0.0.1` | `PORT`, `WEB_INTERNAL_PORT`, `BIND_HOST` (§4) |
| `-AdminEmail`, `-AdminName`, `-AdminLastName` | asked | the first administrator |
| `-InstallFfmpeg`, `-InstallCloudflared` | asked | install them without asking |
| `-CloudflareTunnelToken` | — | installs the cloudflared Windows service (§7) |
| `-ShortcutDir`, `-TaskName` | desktop of all users, `JKN Motors` | where the shortcuts go; the task's name |
| `-ConfigurePower` | off | no sleep / hibernation on mains power |
| `-Rebuild`, `-SkipPrereqs`, `-NoAutostart`, `-NoShortcuts`, `-NoPause`, `-Unattended`, `-DryRun` | off | build again; don't install programs (only check them); skip the task / the shortcuts; don't wait for Enter; ask nothing; plan only |

### Permissions on the server

Because the server task runs as SYSTEM, the script locks the app down: only Administrators and SYSTEM can change the app folder, and only they can read `.env`, `logs\`, the photo folder and the backup folder. So on the server:

- run `npm …` commands (`admin:create`, `admin:reset`, `db:backup`, `db:restore`, `control`) in **PowerShell as Administrator**, in the app folder;
- edit `.env` with **Notepad started as administrator**.

The scripts call `npm.cmd`. If a command with `--` (e.g. `npm run control -- status`) ever complains about unknown options in PowerShell, type `npm.cmd` instead of `npm`.

---

**Manual install.** If you used the script, continue at [§7](#7-the-public-https-address). Steps 1–6 are what the script does, done by hand. Follow them when a step of the script fails, or to see what it did.

## 1. Install the prerequisites

*(setup.ps1 step 2)* In PowerShell **as Administrator**:

```powershell
winget install --id OpenJS.NodeJS.LTS -e
```
```powershell
winget install --id PostgreSQL.PostgreSQL.16 -e
```
```powershell
winget install --id Gyan.FFmpeg -e
```
```powershell
winget install --id Git.Git -e
```

- **Node.js** must be version 24 or newer (`node -v`).
- **PostgreSQL 16**: the installer asks for a password for the `postgres` superuser — store it in the password manager. Keep port 5432 and the default locale.
- **FFmpeg** (optional, recommended): converts videos so they play on every phone. Note the path of `ffmpeg.exe` (`where.exe ffmpeg` in a new window).
- **Git** to get and update the code (`update-app.ps1` needs it).

Close and reopen PowerShell so the new programs are on `PATH`.

## 2. Create the database

*(setup.ps1 step 7)* Open **SQL Shell (psql)** from the Start menu (or `"C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres`), log in as `postgres` and run (choose your own strong password for `jkn`, store it):

```sql
CREATE ROLE jkn LOGIN PASSWORD 'choose-a-long-password';
CREATE DATABASE jkn OWNER jkn ENCODING 'UTF8' TEMPLATE template0;
```

`ENCODING 'UTF8'` is required (Polish letters); `npm run db:migrate` refuses any other encoding. Don't use `$` in the password (see step 4).

## 3. Get the code

*(setup.ps1 step 5; the clone is the "fresh PC" start above)* Clone the release branch, `feature-builder` until `main` holds the release ([§12](#which-branch-the-server-follows)):

```powershell
git clone --branch feature-builder https://github.com/mrlagowsky/jkn-motors-app.git C:\JKN\aplikacja
```
```powershell
cd C:\JKN\aplikacja
```
```powershell
npm ci
```

`npm ci` may print warnings about install scripts of `esbuild` / `unrs-resolver` being blocked — they are harmless.

## 4. Configure `.env`

*(setup.ps1 step 6)*

```powershell
copy .env.example .env
```
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Open `.env` in Notepad and set at least:

```ini
NODE_ENV=production
DATABASE_URL=postgres://jkn:choose-a-long-password@localhost:5432/jkn
SESSION_SECRET=<the value printed above>
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=<a second value: run the same command again>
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
- **`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`** (recommended; optional, the server starts without it; `setup.ps1` and `update-app.ps1` add it when it is missing): a different value from `SESSION_SECRET`, made with the same command (standard base64 of 32 bytes). Next.js reads it during `npm run build` and again while running: with it, the forms keep the same identifiers from one version to the next, so a form opened before an update still works after it. Keep it with the rest of `.env` in the password manager. If you ever change it, run `npm run build` and restart, so the build and the server use the same value.
- Port 465 mailboxes: `SMTP_PORT=465` and `SMTP_SECURE=on`.
- SMS (when the SMSAPI account exists): `SMS_PROVIDER=smsapi`, `SMSAPI_TOKEN=<token from SMSAPI → API → Tokeny API>`. `SMSAPI_TEST=on` lets you try without sending or paying. The sender name is set in the app (Ustawienia → SMS) and must be registered in SMSAPI.
- Push notifications: `npx web-push generate-vapid-keys`, then `PUSH_PROVIDER=webpush`, `VAPID_PUBLIC_KEY=…`, `VAPID_PRIVATE_KEY=…` (the setup script does this by itself). Never change these keys later (phones' subscriptions would break).
- Ports: the supervisor (`npm run serve`) listens on `BIND_HOST:PORT` (default `127.0.0.1:3000`); the web server runs behind it on `127.0.0.1:WEB_INTERNAL_PORT` (default `3001`), which must differ from `PORT`. Nothing to open in the firewall or the router; the tunnel or reverse proxy points at `PORT`.
- `BACKUP_DIR`, `BACKUP_KEEP` and `BACKUP_DAILY_AT` are only the starting values: once the admin saves **Panel techniczny → Kopie zapasowe**, the panel's settings apply ([§10](#10-backups)).
- No `$` in any value: the web server and the worker read `.env` with different parsers.

Everything else (opening hours, phone, NIP, prices, booking days) is entered later in the app, **Administracja → Ustawienia**.

**Changing `.env` later** (Notepad as administrator): double-click **JKN Motors - restart serwera** (or `npm run control -- restart --wait`); a restart reads `.env` again. A changed `PORT` or `BIND_HOST` needs the whole server restarted: `powershell -ExecutionPolicy Bypass -File scripts\windows\restart-app.ps1 -Full`.

## 5. Database, reference data, build

*(setup.ps1 steps 8–9)*

```powershell
npm run db:migrate
```
```powershell
npm run db:seed
```
```powershell
npm run build
```

`db:migrate` creates the tables, checks the encoding and records this installation together with a fingerprint of `SESSION_SECRET`. `db:seed` adds the service catalogue and message templates (safe to run again; it never overwrites edits made in the app). **Never** run `db:seed:demo` here.

## 6. First start and the first admin

*(setup.ps1 steps 10 and 14)*

```powershell
npm run serve
```

`serve` (the supervisor) opens the public port at once and shows the "Trwa aktualizacja / We're updating" page until the app answers; then it starts the web server and the worker, restarts either if it stops and writes logs to `logs\`. It doesn't stop when something is wrong. `.env` errors, a database that doesn't answer yet, a needed `npm run db:migrate` or a missing build are written to `logs\serve-YYYY-MM-DD.log` and shown by `npm run control -- status`. It checks again every 30 s (the database every 5 s), so after you fix `.env` or run `db:migrate` / `build`, the app starts by itself. Configuration errors (e.g. `APP_URL` not https) keep a live install from starting; before HTTPS works (step 7) you can test with `npm run serve -- --force` and open `http://127.0.0.1:3000` **on the server itself**. If the task from step 8 already runs, `serve` refuses to start a second time ("Already running").

In a second PowerShell window in the same folder:

```powershell
npm run admin:create -- --email kuba@jknmotors.pl --first Kuba --last Nazwisko
```

It prints an invite link (valid 7 days). Open it **on the owner's phone** once step 7 works (or on the server before that), set a password (12+ characters) and scan the 2FA QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).

Stop `serve` with **Ctrl+C** when you continue with step 7.

---

**Both ways continue here.**

## 7. The public HTTPS address

The app must be reachable at `APP_URL` (https) from phones on the internet **and** on the workshop Wi-Fi. Staff opening `http://<server-ip>:3000` won't be able to sign in (the browser refuses secure cookies over http); the app redirects such requests to `APP_URL`.

### Recommended: Cloudflare Tunnel (no open ports, free certificate)

1. Move the domain's DNS to Cloudflare (Cloudflare dashboard → Add a site; then change the name servers at the registrar).
2. On the server, as Administrator (the setup script does this with `-InstallCloudflared`):
   ```powershell
   winget install --id Cloudflare.cloudflared -e
   ```
3. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** (Cloudflared) → name it `jkn` → copy the shown `cloudflared service install <token>` command and run it in an Administrator PowerShell (installs a Windows service that starts with Windows). Or give the token to the setup script: `-CloudflareTunnelToken <token>`.
4. In the tunnel's **Public Hostname** tab add: subdomain `app`, domain `jknmotors.pl`, service type **HTTP**, URL **`127.0.0.1:3000`** (`PORT`: the supervisor, which also shows the maintenance page; not `WEB_INTERNAL_PORT`). Write `127.0.0.1`, not `localhost`: on Windows cloudflared may resolve `localhost` to the IPv6 address `::1`, where the server (`BIND_HOST=127.0.0.1`) doesn't listen, and every visitor gets Cloudflare's **502 Bad Gateway**.
5. In `.env`: `APP_URL=https://app.jknmotors.pl`, `TRUSTED_PROXY=cloudflare`, keep `BIND_HOST=127.0.0.1` (default).

Staff on the Wi-Fi use the same address (it goes through Cloudflare, so the workshop needs internet).

**Optional:** while the whole computer is off or rebooting, Cloudflare shows its own error page. A small Cloudflare Worker can show the app's maintenance page instead: [deploy/cloudflare/README.md](../deploy/cloudflare/README.md) (about 5 minutes in the Cloudflare dashboard) [Q49].

### Alternative: your own reverse proxy

A reverse proxy on this computer (e.g. Caddy with automatic Let's Encrypt certificates) listening on 443, forwarding to `127.0.0.1:3000`, with port 443 (and 80 for the certificate) forwarded on the router. Set `TRUSTED_PROXY=proxy`. For staff on the Wi-Fi the router must support NAT loopback, or add a local DNS entry pointing `app.jknmotors.pl` to the server's LAN address. The proxy must keep the `Host` header (or set `X-Forwarded-Host`), or every form fails with "Invalid Server Actions request".

**Known limitation in this release:** behind such a proxy the app records every visitor's address as `127.0.0.1`. The supervisor's front proxy adds the address that connected to it, which is the local reverse proxy, and `TRUSTED_PROXY=proxy` reads the last address added. Per-address sign-in limits then count all visitors together, and sessions and the audit log show `127.0.0.1`. Use Cloudflare Tunnel until this is fixed in `src/server/auth/client-ip.ts`.

## 8. Automatic start, restart and maintenance mode

### The automatic start

*(setup.ps1 step 11)* By hand, in PowerShell **as Administrator**, in the app folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -Start
```

This registers the Task Scheduler task **JKN Motors**. It runs the supervisor (`npm run serve`) from the app folder as SYSTEM, 15 s after Windows starts, without anyone having to sign in, at normal priority, with no time limit, and starts it again every minute if it fails. Running the script again updates the task. Remove it with `scripts\windows\uninstall-autostart.ps1` (add `-RemoveShortcuts` to delete the desktop shortcuts too); data, backups, `.env` and the database stay.

Logs in `logs\` (kept 30 days): `serve-YYYY-MM-DD.log` (the supervisor), `web-YYYY-MM-DD.log`, `worker-YYYY-MM-DD.log`. The setup and update scripts write `setup-…` / `update-…` logs there (kept 90 days).

### Desktop shortcuts

*(setup.ps1 step 12)* On the desktop of every user of the PC:

- **JKN Motors - restart serwera**: restarts the app and shows its progress in a console window. It asks for administrator rights (Windows' UAC prompt). Then:
  - **Quick restart** while the supervisor runs: the web server and the worker stop gracefully and start again, and `.env` is read again. Visitors see the maintenance page for those seconds (usually a few, at most about a minute). People stay signed in.
  - **Full restart** when the supervisor isn't running or doesn't take the request within 15 s. Web and worker are stopped gracefully first (a short maintenance mode), then the task. Server processes of this app that are still left after the grace period are ended, never any other program. Then the task starts again.
  - A live line shows the elapsed seconds and the state of the supervisor, the web server and the worker. It waits up to 180 s for the app and up to 60 s for the worker.
  - Success: green **"Serwer uruchomiony ponownie (w N s)"**, a Windows notification and a sound.
  - Failure: a red message, the last 40 lines of today's serve/web/worker logs, what to do next, and an error notification.
  - If maintenance mode is on (an update, a restore), it says since when and why, and asks before switching it off (default: no).
  - Full restart on purpose (e.g. after changing `PORT`): `powershell -ExecutionPolicy Bypass -File scripts\windows\restart-app.ps1 -Full`.
- **JKN Motors - stan serwera**: the server's state on one screen, refreshed every 2 s until you press a key. It needs no administrator rights.
- **JKN Motors - aplikacja**: opens `APP_URL` in the browser.

### After a reboot, Windows Update or a power cut

Nothing to do. The task starts the supervisor 15 s after Windows starts. It shows the maintenance page at once, waits for PostgreSQL (checking every 5 s), then starts the web server and the worker. The worker catches up a nightly job it missed (backup, reminders) once. The Cloudflare tunnel is a Windows service and starts by itself.

If the app isn't back a few minutes after the PC started, open **JKN Motors - stan serwera**, then use **JKN Motors - restart serwera** (troubleshooting: §13).

To keep restarts at night and the PC on:

- **Settings → Windows Update → Advanced options → Active hours**, e.g. 6:00–23:00 [Q56];
- **Settings → System → Power**: never sleep (`setup.ps1 -ConfigurePower` sets sleep and hibernation on mains power to never);
- in the BIOS/UEFI, if available: "Restore on AC power loss: Power On", so the PC starts again after a power cut.

### From the command line: `npm run control`

In PowerShell as Administrator, in the app folder (`status` works without administrator rights):

| Command | What it does |
|---|---|
| `npm run control -- status` | state of the supervisor, the web server and the worker, ports, unplanned restarts, the last restart (`--json` for scripts) |
| `npm run control -- restart --wait` | quick restart of web + worker (as the shortcut); `--wait` follows the progress until the app answers again |
| `npm run control -- maintenance on --reason "aktualizacja" --wait` | maintenance mode: web + worker stop and everyone sees the maintenance page, also after a reboot, until it is switched off |
| `npm run control -- maintenance off --wait` | ends maintenance mode; the app starts again |
| `npm run control -- wait-ready --timeout 180` | waits until the app answers |

`--timeout <s>` (default 180) applies to every `--wait`. Exit codes: 0 done, 1 error, 2 timed out, 3 the server isn't running. `restart` refuses while maintenance mode is on. "Ready" means the app itself answered `/api/health` and reached the database. Other problems it reports (no backup yet on a new install, the worker's first heartbeat) are printed as a note.

`Stop-ScheduledTask "JKN Motors"` ends the supervisor at once, not gracefully, and may leave the web server and the worker running on their own. Prefer the shortcut or `npm run control`. If you stop the task, start it again with `Start-ScheduledTask "JKN Motors"`; the restart shortcut's full restart also ends leftovers first.

### The maintenance page

Visitors get the page **"Trwa aktualizacja / We're updating"** whenever the supervisor runs but the app can't answer:

- while it starts (after a reboot), restarts, or waits for the database;
- while it can't start: configuration errors, a needed `db:migrate`, a missing build;
- in maintenance mode;
- for a few seconds after a crash, until the web server is started again;
- during an update (`update-app.ps1`; while `npm ci` runs, a small stand-in server shows the same page).

The page is in Polish first, then English, in the brand's dark design. It says the app is being updated and will be back in a few minutes, and that your data is safe. It has an **Odśwież · Refresh** button. It checks every 10 s whether the app is back and then reloads by itself; without JavaScript it reloads every 30 s. The page is answered with HTTP 503 and `Retry-After: 15`. `/api/health` answers 503 `{"status":"maintenance",…}` meanwhile, so an uptime monitor reports those minutes as down; other API calls get 503 `{"error":"maintenance"}`.

When the **whole computer** is off or rebooting, there is no supervisor to answer:

- phones that opened the app before still show the page, from the app's service worker;
- everyone else sees Cloudflare's error page, unless the optional Cloudflare Worker is set up ([deploy/cloudflare/README.md](../deploy/cloudflare/README.md)).

The page doesn't appear under `npm run dev` or `npm run demo:start`; they have no supervisor. To change the text, see [EXTENDING.md](EXTENDING.md#the-maintenance-page) [Q47, Q48].

## 9. Check that everything works

1. Sign in as the owner at `APP_URL/zespol/logowanie` from a phone.
2. **Więcej → Administracja → Panel techniczny**, tab **Stan**: every section should be green. It tells you in plain Polish what to fix (worker not running, e-mail not connected, no backup yet, `.env` problems…). Use **Wyślij testowy e-mail** / **Wyślij testowy SMS** and **Zrób kopię teraz**.
3. **Serwer aplikacji** (on Stan) shows whether the app runs under the supervisor: running since, version, state of the page and of the worker, unplanned restarts, the last restart. **Uruchom ponownie aplikację** asks for a fresh 2FA code and a confirmation, then restarts the web server and the worker. Customers briefly see the maintenance page and everyone stays signed in. Each restart is recorded in Dziennik zmian. The button works only under the supervisor (the **JKN Motors** task); under `npm run dev` or a demo it is disabled.
4. Tab **Kopie zapasowe**: set the backup folder and a second copy (§10).
5. `https://app.jknmotors.pl/api/health` answers `{"status":"ok",…}` — point a free uptime monitor (e.g. UptimeRobot) at it to get an e-mail if the server goes down.
6. **Administracja → Ustawienia**: fill in everything marked "do uzupełnienia" (phone, opening hours, legal data, privacy notice, labour rate, SMS sender…) and, to switch on online booking, the booking days. Data retention (deleting old media/anonymising) is off until you set it.
7. **Stanowiska**: check the bays. **Katalog** / **Szablony**: review texts.
8. **Zespół → Dodaj pracownika**: after the 2FA confirmation the app shows the employee's invite link with a QR code — send it or let them scan it. "Reset dostępu" on an employee gives a new link (forgotten password, lost phone).
9. Create the first customer (**+ → Nowy klient**) with your own phone/e-mail and go through the invite, sign-in and a test visit.

## 10. Backups

**What a backup is.** One file, `jkn-backup-YYYY-MM-DD_HHmm.tar.gz`. It holds the whole database (including queued messages) and every photo and video, plus a manifest: program version, schema version, row counts and the `SESSION_SECRET` fingerprint (never the secret itself). The worker makes one every night; by hand: **Zrób kopię teraz** in the panel, or `npm run db:backup`.

**Settings: Panel techniczny → Kopie zapasowe.** The admin sets:

- the backup folder;
- how many backups to keep (1–365; older ones are deleted only after a good new backup, other files in the folder are never touched);
- the daily time, or off;
- a **Kopia dodatkowa** folder with its own count (empty = off).

Until the first save, the `.env` values apply: `BACKUP_DIR`, `BACKUP_KEEP` (14) and `BACKUP_DAILY_AT` (02:30). After it, the panel's settings apply and those `.env` lines are ignored. No restart is needed: the folder and counts apply from the next backup, a new time within a minute.

- To change the settings, the panel asks for a fresh 2FA code (**Zmień ustawienia**).
- Both folders must be full paths (a drive letter, or a network path `\\NAS\kopie`), outside the app folder and outside the photo folder (`STORAGE_DIR`). The second copy must not be the main folder or inside it.
- Before saving, the app creates each folder and writes and removes a test file. A folder that doesn't answer within 15 s is reported as unreachable.
- Both folders on the same disk is allowed, with a warning.
- Every change is recorded in **Dziennik zmian** (system / backup_config).

**Kopia dodatkowa (the second copy).** After every good backup, the file is copied to the second folder (another disk, a USB disk or a network share), and the newest N are kept there. It needs free space for the file plus 64 MB. If the copy fails, the backup still counts as good:

- Panel techniczny shows a yellow warning;
- `npm run db:backup` prints it and still exits successfully;
- the staff home banner doesn't show it [Q52].

**Where to put the second copy.** The server runs as the Windows SYSTEM account, which doesn't see what a signed-in person sees:

- a **USB disk** by its letter (e.g. `E:\JKN-kopie`) works while it is plugged in;
- a **mapped network drive** (`Z:`) and a person's **OneDrive** folder are **not** visible to SYSTEM;
- a **NAS** must be entered as a network path, e.g. `\\NAS\kopie`. If the PC is in a Windows domain, give the computer account (`PCNAME$`) write access to the share.
- In a workgroup (the usual small-office setup), SYSTEM reaches the NAS without a user name. Allowing guest write on the share would let anyone on the network reach the backups, so store the NAS login for SYSTEM instead. One way, in PowerShell as Administrator (not yet tried on the workshop PC; replace `NAS`, the user and the password):
  ```powershell
  $a = New-ScheduledTaskAction -Execute "cmdkey.exe" -Argument "/add:NAS /user:NAS\kopie /pass:<password>"
  Register-ScheduledTask -TaskName "JKN cmdkey" -Action $a -User "SYSTEM" -RunLevel Highest | Out-Null
  Start-ScheduledTask "JKN cmdkey"; Start-Sleep 5; Unregister-ScheduledTask "JKN cmdkey" -Confirm:$false
  ```
  Then save the folder in Kopie zapasowe: saving checks that the server can write there. If someone tries this on a development PC instead, note that there the check runs as the signed-in person, not as SYSTEM.

**Download.** On Kopie zapasowe, **Pobierz** next to a file downloads it. It asks for a fresh 2FA code and is recorded in Dziennik zmian (backup_downloaded) [Q54].

**Keep it safe.**

- Backups contain every customer's personal data (RODO): keep them on encrypted storage (e.g. BitLocker) and keep downloaded copies encrypted.
- Without a working second copy, also copy backups off the computer regularly: fire, theft or a dead disk take the backup folder with them [Q50].
- **Keep `.env` in the password manager**: a backup can't be restored without the same `SESSION_SECRET`.

The panel shows the last backup and the second copy. The staff home warns the admin when the last backup is older than 2 days or failed.

## 11. Restore, or move to another computer

**Kopie zapasowe** in the panel shows these commands with the newest backup's path filled in. There is no restore button: a restore replaces the whole database and all photos.

**On this computer** (PowerShell as Administrator, in the app folder):

1. Stop the app, keeping the maintenance page up:
   ```powershell
   npm run control -- maintenance on --reason "restore" --wait
   ```
   (The panel shows `Stop-ScheduledTask "JKN Motors"` here. That works too, but then visitors get no page, and afterwards you start the task with `Start-ScheduledTask "JKN Motors"`.)
2. Restore:
   ```powershell
   npm run db:restore -- "D:\JKN\kopie\jkn-backup-2026-11-18_0230.tar.gz" --replace
   ```
   The current database is saved first as `jkn-before-restore-….dump` in the backup folder set in the panel (else `BACKUP_DIR`), and the current photos are moved aside.
3. Start the app again:
   ```powershell
   npm run control -- maintenance off --wait
   ```

**On a new (or repaired) computer:**

1. Install with the same **`.env`** as before (from the password manager; adjust paths if the folders differ).
   - **With the setup script:** clone the code (the release branch, [§3](#3-get-the-code)), put that `.env` into the app folder, then run the script; it keeps an existing `.env`. Press Enter at the first-administrator question: the accounts come back with the backup. The script starts the server, so stop the app before the restore: `npm run control -- maintenance on --reason "restore" --wait`.
   - **By hand:** steps 1–5, with an **empty** database created as in step 2.
2. Copy the newest `jkn-backup-….tar.gz` to the computer (from the second copy, a USB disk, or **Pobierz**) and run:
   ```powershell
   npm run db:restore -- "D:\JKN\kopie\jkn-backup-2026-11-18_0230.tar.gz"
   ```
   It unpacks the file and checks the `SESSION_SECRET` fingerprint (it refuses on mismatch, with instructions). It restores the database (also from Windows to Linux and back), copies the photos into `STORAGE_DIR`, migrates the schema to this program version and compares row counts with the manifest. If the database or `STORAGE_DIR` already holds data it stops; `--replace` replaces them. After the setup script the new database already holds its tables and reference data, so add `--replace`.
3. Start the app: after the script, `npm run control -- maintenance off --wait`; by hand, step 8. If the address stays the same, point the tunnel (step 7) at the new computer.
4. **Panel techniczny → Kopie zapasowe**: the backup settings come back with the database. Check that the folders exist on this computer. A drive letter that isn't there (no `D:`) makes every backup fail until you change it.

**Moving:** stop the old server first (`npm run control -- maintenance on --wait`), make a fresh `npm run db:backup` and restore that one, so no message is sent twice. When the new one works, remove the old one's automatic start (`scripts\windows\uninstall-autostart.ps1 -RemoveShortcuts`), so the two never run at the same time.

## 12. Updating to a new version

An update keeps every customer, car, visit, photo and setting: the database is updated in place (`db:migrate`), never rebuilt, and the script makes a full backup first.

**When:** outside opening hours (after closing time or at the weekend), never while cars are being checked in. Tell the staff beforehand to finish what they are typing: for several minutes everyone sees the maintenance page.

**How long:** the backup of the database and of all photos and videos (the script shows how long the last one took, and this grows with the photos), plus `npm ci` when the libraries changed (3–6 min), the build (1–3 min), the database update and the start (1–2 min). Before it switches anything off, the script prints an estimate.

### Which branch the server follows

The server follows one git branch and updates to whatever is at its tip. Today [Q57]:

- the server was installed from **`feature-builder`**, the branch with the app; **`main`** on GitHub holds only the empty first commit ("Initial commit");
- `update-app.ps1` always runs the copy that is already on the server. The improved script of version 1.1.0 is used only from the update after the one that installs it.

**This update (to 1.1.0)** still runs the old script. Its default branch is `main`: without `-Branch` it stops at step 1 ("Aplikacja jest na gałęzi „feature-builder”…") and changes nothing. Run it with the branch:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\update-app.ps1 -Branch feature-builder
```

The old script's `-DryRun` doesn't fetch: it only lists the steps.

**From the next update on** (the 1.1.0 script): without `-Branch` it follows the branch the app folder is on, using that branch's upstream (`git branch -vv` shows it in brackets, e.g. `[origin/feature-builder]`), and prints "Śledzę gałąź origin/feature-builder". `-Branch <name>` still works, and must name the branch the folder is on.

**Optional, once: switch the server to `main`.** Recommended, so that only released versions reach the workshop: `main` = what the server runs, `feature-builder` = development. While the server follows `feature-builder`, anything pushed there goes live with the next update.

1. The developer moves `main` to the released commit: `git push origin feature-builder:main` (git refuses it if it isn't a fast-forward).
2. On the server, PowerShell as Administrator, in `C:\JKN\aplikacja`. The app keeps running, no file changes:
   ```powershell
   git -c safe.directory=C:/JKN/aplikacja fetch origin
   ```
   ```powershell
   git -c safe.directory=C:/JKN/aplikacja rev-parse HEAD origin/main
   ```
   Both lines must show the same commit. If they don't, stop: the server isn't on the released version (update it first).
   ```powershell
   git -c safe.directory=C:/JKN/aplikacja checkout -B main origin/main
   ```
   Not a plain `git checkout main`: an old local `main` may still point at "Initial commit", and checking it out would replace the app's files under the running server.
3. `git -c safe.directory=C:/JKN/aplikacja status --short` shows nothing, and `git -c safe.directory=C:/JKN/aplikacja branch -vv` shows `* main [origin/main]`.
4. From then on: the plain update command, without `-Branch`. A release = the developer fast-forwards `main` to the tested commit.

### Before you run it

PowerShell **as Administrator**:

1. `cd C:\JKN\aplikacja`
2. `git -c safe.directory=C:/JKN/aplikacja status --short` shows no changed files. `git -c safe.directory=C:/JKN/aplikacja log -1 --oneline`: note this commit, it is the version to go back to.
3. `npm.cmd run control -- status`: the server runs. **Panel techniczny → Kopie zapasowe**: the last backup is good and the backup disk is plugged in.
4. Optional: see what would happen with `-DryRun` ([below](#what--dryrun-shows)).

### Run it

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\update-app.ps1
```

(For the update to 1.1.0: with `-Branch feature-builder`, see above.)

Or without typing anything: double-click the desktop shortcut **JKN Motors - aktualizacja**, or `aktualizuj-aplikacje.cmd` in the app folder. Both run the same script. `setup.ps1` creates the shortcut; on servers installed earlier the first update run by a script that knows about it (1.1.2 or later) adds it once. A shortcut you delete is not added again (only `setup.ps1` would).

It asks for administrator rights and shows each step in Polish:

1. Checks git, that nobody changed files in the app folder, the branch it follows, that no other update is running (a second one is refused: "Aktualizacja już trwa…"), and the server.
2. `git fetch`. With nothing new it stops here and changes nothing (no downtime). Then, still before any downtime, it stops with a message and changes nothing when:
   - files in the app folder that aren't in git are in the way of files the new version adds (it lists them);
   - `npm ci` is needed but the npm registry doesn't answer, or the app's disk has less than 3 GB free (1 GB when only the build runs);
   - the disk of the backup folder is missing (e.g. an unplugged USB disk) or has too little room for the backup;
   - `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` in `.env` isn't a valid key.

   It also shows how long the last backup took and the estimated downtime.
3. Maintenance mode on: visitors see the maintenance page from here on.
4. `npm run db:backup`.
5. `git merge --ff-only` to the new version.
6. `npm ci`, only when `package.json` or `package-lock.json` changed. Windows can't replace files the running supervisor uses, so the task is stopped meanwhile and a stand-in server keeps showing the maintenance page on `PORT`.
7. When `.env` has no `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` yet, it appends one (once; no other line of `.env` changes; the value is never shown or logged) and says so: **then update the copy of `.env` in the password manager.** Then `npm run build`.
8. `npm run db:migrate`, `npm run db:seed`.
9. Restarts the supervisor, so it runs the new version too (the public port is closed for a few seconds). Then maintenance mode off, a wait until the app answers, a Windows notification.

**Afterwards:** it ends with "Zaktualizowano do wersji … (…)". Check `npm.cmd run control -- status`, **Panel techniczny → Stan** (version, worker) and a quick test on a phone, and keep the printed backup path. **Ask everyone who has the app open to close it and open it again** (the installed app: swipe it away and start it; a browser: reload the page); see [Phones after an update](#phones-after-an-update).

Options: `-DryRun` (plan only, below), `-Force` (rebuild and restart even when there is nothing new), `-CleanInstall` (always `npm ci`), `-Branch <name>` (must be the branch the folder is on; default: that branch's upstream), `-NoPause`. Log: `logs\update-YYYY-MM-DD_HHmmss.log`.

### What `-DryRun` shows

(The 1.1.0 script; the old one only lists the steps.) It asks for administrator rights like an update, because `.env` and the app's `.git` folder are for administrators only. It doesn't switch on maintenance mode and makes no backup, merge, `npm ci`, build or database change; it doesn't touch `.env` or the task. It does run `git fetch`, which only updates git's copy of the server's branch (`origin/<branch>` and `FETCH_HEAD`), never the app's files. It prints:

- the branch it follows ("Śledzę gałąź …");
- the incoming commits and the changed files, or "Masz już najnowszą wersję" when there is nothing new;
- whether `npm ci` will run, and whether the database structure changes (the names of the new migration files);
- the checks of step 2, as warnings instead of stopping;
- how long the last backup took and the estimated downtime;
- whether `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` will be added to `.env`;
- the plan of steps 3–9.

### If it fails

- **Before the code changed** (the checks, `git fetch`, the backup, a refused `git merge`): nothing was changed. Maintenance mode is switched off again and the app keeps running the old version.
- **After that:** maintenance mode stays on, also across a reboot, so a half-updated app never starts. **First choice: fix the cause and run `update-app.ps1` again; it finishes the interrupted update.** The script also prints numbered steps back to the previous version: `Stop-ScheduledTask`, `git reset --hard <old>`, `npm.cmd ci --include=dev` if needed, `npm.cmd run db:restore -- "<backup>" --replace` only when `db:migrate` had already changed the database structure, `npm.cmd run build`, removing `run\maintenance.flag`, `Start-ScheduledTask`.
- **Fix forward once the new version has been used.** Never restore the backup after anyone has worked in the new version (e.g. when step 9 timed out after maintenance mode had been off for a while): every entry since the backup would be lost and queued messages could go out a second time. Report the problem instead; the fix comes as a next version, installed with the same update.

`db:migrate` refuses to run when the database is newer than the program (e.g. after restoring a newer backup) and tells you what to do.

### Phones after an update

- A page opened before the update loads the new version by itself at the next navigation (a tap on a link or a menu item).
- From version 1.1.0 on, an app left open (the installed app on a phone, a browser tab) checks for a new version when it comes back to the screen and every few minutes. When nothing is being typed it reloads by itself; otherwise it shows a bar with **Odśwież**. A form sent from a page of the old version shows a notice to refresh instead of failing.
- The update to 1.1.0 itself is made while the phones still run pages of the old version, which don't do this yet: that is why, this time, everyone closes and reopens the app.
- `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` keeps the identifiers of the forms the same from one version to the next, so a form of a screen that didn't change keeps working across an update. They change once more on the update that adds the key. The update to 1.1.0 runs the old script, which doesn't add it, so the next update does. To add it now instead: right after this update, still outside opening hours, run `update-app.ps1 -Force` once (another few minutes of maintenance).

**By hand** (PowerShell as Administrator, in the app folder), the same order:

```powershell
npm run control -- maintenance on --reason "update" --wait
```
```powershell
npm run db:backup
```
```powershell
git pull --ff-only
```

Only if `package.json` or `package-lock.json` changed (the public port has no page meanwhile):

```powershell
Stop-ScheduledTask "JKN Motors"
```
```powershell
npm ci --include=dev
```

Then, if `.env` has no `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` line yet, add one as in [§4](#4-configure-env) (Notepad as administrator; update the password manager's copy), and build:

```powershell
npm run build
```
```powershell
npm run db:migrate
```
```powershell
npm run db:seed
```

Restart the supervisor so it runs the new code. Maintenance mode survives this, and web and worker are already stopped, so ending the task is safe here:

```powershell
Stop-ScheduledTask "JKN Motors"; Start-ScheduledTask "JKN Motors"
```
```powershell
npm run control -- maintenance off --wait
```

## 13. Troubleshooting

| Problem | What to do |
|---|---|
| Visitors keep seeing "Trwa aktualizacja / We're updating" | Open **JKN Motors - stan serwera** (or `npm run control -- status`). The state says why: **blocked** ("nie może wystartować", with the reason: fix `.env`, run `npm run db:migrate` or `npm run build`; it retries by itself), **waiting_db** (start the PostgreSQL service), **maintenance** (switched on by an update, a restore or a person: the restart shortcut offers to switch it off, or `npm run control -- maintenance off --wait`; not while an update or restore is running). |
| The status shortcut says the server isn't running | Double-click **JKN Motors - restart serwera** (it starts the task), or `Start-ScheduledTask "JKN Motors"`. |
| The restart shortcut didn't help | Read the log lines it shows; try `powershell -ExecutionPolicy Bypass -File scripts\windows\restart-app.ps1 -Full`; then reboot the PC (the server starts by itself). |
| "Port 3000 … is used by another program" / "Port 3001 (WEB_INTERNAL_PORT) … is used" in the status or `logs\serve-*.log` | An old server process is still running. Use the full restart above (it ends this app's leftovers) or reboot. |
| `npm run serve` says "Already running" | The task already runs the server; use `npm run control` or the shortcuts. |
| The update failed | Follow the numbered steps it printed, or fix the cause and run `update-app.ps1` again; details in `logs\update-*.log`. |
| The update stops with "lokalne zmiany" (local changes) | Someone changed files in the app folder; `git status` shows which. Undo them (`git checkout -- <file>`) and run it again. |
| The update stops with "Aplikacja jest na gałęzi „feature-builder”, a aktualizacja dotyczy „main”" | The old script (before 1.1.0) defaults to `main`: run it with `-Branch feature-builder` (§12). |
| The update stops with "Aktualizacja już trwa…" | Another update (or its `-DryRun`) runs in another window: let it finish. If none runs, close every PowerShell window (or reboot) and try again. |
| The update stops with "pliki spoza git, które nowa wersja dodaje" | Move the listed files out of the app folder (or delete them) and run it again; nothing was changed. |
| The update stops with "Rejestr bibliotek npm nie odpowiada" or too little free space | No internet, or the npm registry is down, or the disk is full. Nothing was changed: fix it and run it again later. |
| The status shows "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: must be standard base64…", or the update stops on that key | The line in `.env` was changed by hand. Put back the value from the password manager, or delete the line (`update-app.ps1` and `setup.ps1` add a new one), then build and restart. |
| `git` says "dubious ownership" | `git config --global --add safe.directory C:/JKN/aplikacja` (the update script handles this itself). |
| "Access denied" running `npm …` or opening `.env` on the server | Use PowerShell / Notepad **as administrator** (the setup script restricts these files). |
| Panel techniczny: "Kopia dodatkowa się nie udała" | Plug in the USB disk, or check the NAS share and its free space; the folder is set in Kopie zapasowe (§10). |
| Saving Kopie zapasowe: the folder "nie odpowiada" or can't be written | A network share must be a `\\NAS\…` path that SYSTEM may write to (§10); a USB disk must be plugged in. |
| **Uruchom ponownie aplikację** is greyed out | The app doesn't run under the supervisor (development, demo) or the task isn't running: see the status shortcut. |
| The server doesn't start: "Configuration errors" in the status | Fix the listed `.env` lines (Panel techniczny explains each in Polish); the server checks again every 30 s. |
| "The database needs N migration(s)" | `npm run db:migrate`; the server starts by itself afterwards. |
| Staff bounce back to the sign-in screen | They opened the server by IP or http: use `APP_URL`. |
| "Invalid Server Actions request" on every form | The reverse proxy rewrites `Host`; keep it or set `X-Forwarded-Host`. |
| Panel techniczny: "Proces w tle nie działa" | Restart with the shortcut; read `logs\worker-*.log`. |
| Do kontaktu → Problemy: "Nie wysłano: ten kanał … nie jest podłączony" | E-mail/SMS not connected in `.env`; after fixing, restart with the shortcut. |
| Owner lost the 2FA phone or password | On the server: `npm run admin:reset -- --email owner@…`, open the printed link. |
| An employee lost access | Zespół → the employee → Reset dostępu. |
| "SESSION_SECRET does not match this database" | Put back the original `SESSION_SECRET` from the password manager. |
| Restore says the backup belongs to another `SESSION_SECRET` | Same; only if it is lost for good use `--force-key` (everyone sets up 2FA again, old links stop working). |
| Never run `npm test` or `npm run test:e2e` on the server | They wipe their database; they refuse unless its name ends in `_test`. |
