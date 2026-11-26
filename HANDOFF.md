# JKN Motors — session handoff (2026-11-26, release 1.1.0)

Paste this into a new Claude Code session opened in the app folder. Project rules: CLAUDE.md / AGENTS.md. Specs: `docs/spec/`. Status: `docs/progress.md`. Decisions: `docs/assumptions.md` (A-72 … A-94 are 1.1.0). Owner questions: `docs/open-questions.md` (Q47 … Q71 are new). Release notes for the owner (Polish): `docs/releases/1.1.0.md`.

## Where things stand

- Repo `github.com/mrlagowsky/jkn-motors-app`, branch **feature-builder**. `main` holds only "Initial commit" (Q57).
- **Production:** the workshop's Windows 11 PC, installed from `feature-builder` around 19.11.2026. It runs **1.0.0 at commit 93c7fac** with real customers, cars, zlecenia and staff. Address `https://jknmotorsapp.com` (Cloudflare DNS). The Cloudflare Tunnel public hostname points to **`http://127.0.0.1:3000`**, not `localhost`: cloudflared on Windows resolved `localhost` to `::1` and returned 502 (Q45 answered).
- **1.1.0** is the owner's feedback of 26.11.2026, with his final decisions recorded in A-72 … A-91. It was built in two waves of parallel agents in this working tree on `feature-builder`; `package.json` says 1.1.0.
  - The build added migrations `drizzle/0010_feedback_schema.sql`, `drizzle/0011_feedback_data.sql` and their snapshots, plus new routes and files.
  - Committed on `feature-builder` (release commit 9cfd074 + a docs follow-up) and pushed to `origin/feature-builder` with the user's OK on 26.11.2026. Not yet deployed on the server.
  - **Do not push or deploy anything further without the user's explicit OK.**
- 1.0 operations work (commit 4fc20c3) is live: supervisor with maintenance page, `npm run control`, Panel techniczny (Stan, Kopie zapasowe), Windows scripts. See progress.md, "Server operations".

## What 1.1.0 contains

Details are in progress.md and A-72 … A-94.

- **Zlecenia and numbering:** zlecenia are numbered N/RRRR. `0011` renumbers existing data once and keeps the old numbers in `visits.previous_number`.
- **Pozycje:** several at once (batch form, 1–30 lines); the historic entry on one screen.
- **Rules:**
  - F1: no reason when adding pozycje.
  - R2: one approval choice per save.
  - R5: torque optional behind `checklists.torqueRequired`.
- **Prices:** 0 zł is hidden from customers; a quote with no amount can't be sent.
- **Owners and mileage:**
  - Detach/attach a car's owner (admin, 2FA for attach).
  - Per-car service intervals.
  - Periodic mileage question, built but OFF by default.
- **Check-in:** a `/przyjecie` picker, and the "+" → "Przyjmij auto" bug is fixed.
- **Updates while the app is open:** version-skew handling (BuildWatcher, error page); forms keep typed values.
- **Workshop view** for employees without `customers.view`: `/zadania`, first names only, enforced in `src/server/authz/privacy.ts`.
- **Logo** centred in every header.
- **Deployment:**
  - `update-app.ps1` hardened: pre-checks, lock, upstream branch, dry run with fetch.
  - Optional `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`.
  - INSTALL.md §12 and EXTENDING.md rewritten.

## What is verified

- On the final merged tree (26.11.2026): `npm run typecheck`, `npm run lint`, `npm run db:check` (12 migrations), the full vitest suite (61 files, 545 tests; baseline 395), `npm run build` and the full Playwright suite in one run (32 scenarios, incl. the new check-in-mobile, historic-entry, mileage-intervals, ownership, prices and workshop specs) — all green.
- Upgrade rehearsal: a worktree of 93c7fac seeded demo data plus old-shape extras (historic entries that took numbers, a cancelled order, brake fluid with torque); the new `scripts/migrate.ts` migrated it in 1.7 s (numbers 1/2026 … 8/2026 gapless, historic entries NULL with previous_number, capabilities and torque fixed, audit rows), `db:seed` added 3 templates and was idempotent; the production build then ran against that database.
- Checked by hand in the browser at 375 px on that upgraded database: `/zadania`, the order screen in the workshop view, the batch form (no layout shift, "bez ceny" footer, sticky bars), `/przyjecie`, check-in errors, the historic-entry due preview, the office car page.
- `tests/integration/feedback-migration.test.ts` runs the shipped `0011` SQL on pre-release-shape data:
  - it changes nothing on an empty database;
  - a second run changes nothing;
  - the next check-in continues the numbering.
- `update-app.ps1 -DryRun` passes on the dev copy, and every `scripts/windows/*.ps1` file parses in PowerShell 5.1.
- An adversarial review's 14 confirmed findings were fixed (covered by the runs above):
  - The batch form's chips bar keeps its height at 0 lines.
  - The footer shows "bez ceny" instead of 0,00 zł.
  - A quick-add chip no longer drops an unsent batch draft.
  - The upload tray sits above the sticky action bars (shared `ActionBar`).
  - The "Jest nowa wersja" banner reserves its space.
  - The leftover "wizyta" wording in the campaign filter and the customers CSV is fixed.
  - Detach/transfer cancels queued mileage questions, revokes mileage links and clears the claim.
  - A historic entry goes to the owner at its date.
  - A former owner doesn't see the new owner's nickname or plate.
  - A batch resend with changed lines is refused (`batch_already_saved`).
  - The historic-entry and car forms accept mileage with separators.
  - Search and picker actions catch errors (`onActionError`) instead of replacing the page.
  - `update-app.ps1` releases its lock before waiting for Enter.

## What is NOT verified yet (do this first)

1. A real iPhone/Android pass (installed PWA) on the production build after the deploy; e2e ran on Chromium (Pixel 7 / 375 px emulation) only.
2. Screens not opened by hand (covered only by e2e): the owner card and `/pojazdy/[id]/wlasciciel`, the interval card and `/pojazdy/[id]/interwal`, `/garaz/przebieg`, the `/s` mileage page, the build banner.
3. The new `update-app.ps1` has never had a real (non-dry) run; its first real use is the update after 1.1.0 (this deploy runs the server's old script). Optional: a rehearsal as Administrator on a second folder (`-AppDir`, `-RunDir`, `-TaskName`).
4. The migration was rehearsed on demo data, not on a copy of the live database.
5. Q58 answered (no paper order numbers): `0011` runs unchanged.

## Deploying 1.1.0 (owner's steps: docs/releases/1.1.0.md, INSTALL.md §12)

- The release is on `origin/feature-builder` (pushed 26.11.2026, fast-forward of 93c7fac).
- On the server, outside opening hours, as Administrator:
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\windows\update-app.ps1 -Branch feature-builder
  ```
  The server still runs its OLD script; without `-Branch` it stops at step 1. `npm ci` runs (package.json changed), so the server needs internet. The backup is automatic.
- After: Panel techniczny → Stan shows 1.1.0. Staff close and reopen the app: 1.0 pages have no build watcher.
- Optional, later: `update-app.ps1 -Force` once adds `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. Then the `.env` copy in the password manager must be updated.
- **Fix forward:** after `0011`, the 1.0 code can't run on the database. Restore the update's backup only if nobody has used the new version yet.
- The admin's checks after the update:
  - Zespół: who gets "Biuro".
  - Do kontaktu assignments and VIP contact persons of employees now in the workshop view.
  - The mileage-question templates before switching the question on.
  - Cars archived earlier as sold → "Odepnij od klienta (sprzedane)".

## What remains

- **Owner dashboard and revenue shares (request A of 19.11.2026), never built** (Q71). The planned design keeps the user's words: "Owner dashboard available to admins and a module that will be able to calculate how much revenue has been generated by each employee each month, the revenue should be broken down into costs of parts, labour etc. the goal is that we can share a percentage of revenue with employees based on how much they generate." Defaults to build as configurable [PROPOZYCJA] (record them in assumptions and open questions):
  - **Share rates:** % of labour net plus a separate % of parts net, per employee, with valid-from history.
  - **Attribution:** a pozycja is attributed via `performedBy` and can be split by % between employees; pozycje without a performer go to an "unassigned" bucket.
  - **Month:** the handover month (Europe/Warsaw), with a setting to use the month the work was performed instead.
  - **What counts:** only approved pozycje of handed-over zlecenia; historic entries and other workshops are excluded (confirm).
  - **Corrections and statements:**
    - manual +/− adjustments with a reason;
    - monthly statements that snapshot the numbers, can be reopened (versioned) and are marked paid;
    - CSV export for Polish Excel (`;`, decimal comma, UTF-8 BOM).
  - **Money:** integer grosze; breakdown into labour / parts / net / gross per employee.
  - **Pages and access:**
    - `/admin/pulpit`: monthly KPIs, a per-employee table and trends (reuse the raporty `Bars`);
    - `/admin/rozliczenia`: the settlements;
    - admin only (`assertAdmin`), money changes audited in the same transaction, step-up for statements and rate changes.
  - **Build items:** a new migration (the next free number after 0011), demo seed rates, tests.
  - **Open:** a share of the parts *margin* would need a purchase cost per pozycja.
- **"Zmień datę wpisu"** (correct a historic entry's date after saving) is not built (Q70).
- **Owner questions:**
  - Q1–Q5, Q7 and the product questions are still open; Q6 and Q45 are answered.
  - Server and operations: Q47–Q57.
  - 1.1.0: Q58–Q71.
- **Known limits, by decision:** in the workshop view these are hidden only in the UI; the server still allows them for any staff member (A-75):
  - cancelling;
  - sending quotes;
  - media flags and delete;
  - archiving;
  - editing car data;
  - Terminarz actions.
- **Docs this pass didn't touch:**
  - INSTALL.md still uses `app.jknmotors.pl` as its example address. The real one is `jknmotorsapp.com`.
  - INSTALL.md §8 links to `EXTENDING.md#the-maintenance-page`, a heading that doesn't exist.
  - "Prepare the server PC" (below) is not yet in INSTALL.md.
- **r5 nits not addressed:** the exit code of the elevated copy of `update-app.ps1` is lost. It is also unknown whether Task Scheduler's restart-on-failure fires during `npm ci`.

## Server PC preparation (for INSTALL.md, not yet added)

- **Hardware and accounts:**
  - wired Ethernet, a UPS, a second disk or NAS for backups;
  - Pro is recommended (BitLocker, RDP); on Home use Device encryption;
  - no auto-logon needed (the app runs as SYSTEM);
  - Defender on, the PC not used for browsing, a separate standard account for staff.
- **Windows settings:**
  - full Windows Update first;
  - `tzutil /s "Central European Standard Time"`;
  - rename the PC;
  - `powercfg /change standby-timeout-ac 0`, `hibernate-timeout-ac 0`, `disk-timeout-ac 0`, `powercfg /hibernate off` (also disables Fast Startup);
  - Windows Update active hours 6–23 and "notify when restart required";
  - NIC power saving off.
- **BIOS:** "Restore on AC power loss: Power On", ErP off.
- **Network:** a DHCP reservation for the PC.
- **Remote access:** RDP over VPN (Pro) or Quick Assist.

## Constraints

- **Publishing and secrets:**
  - Don't push or publish without explicit approval.
  - Don't extract credentials from credential stores.
  - Never print passwords, invite links, 2FA codes or `.env` values in chat.
- **Production and tests:**
  - Never run tests or scripts against the production database.
  - Test databases must end in `_test`.
  - If this PC is the server, develop in a separate clone, not in `C:\JKN\aplikacja`.
- **Windows PowerShell 5.1:** no `&&`, `||`, ternary or `??`. Refresh PATH in each new shell. git is GitHub Desktop's bundled binary.
