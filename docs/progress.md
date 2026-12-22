# Progress

Phases follow build spec §15. Each phase ends with a gate the owner checks on real phones.

## Phase 0 — Foundation ✅ (14.10.2026)

**Exit gate:** "Every employee signs in on their own phone; a test customer receives an invite and activates." Covered by the end-to-end test `tests/e2e/phase0.spec.ts` (phone viewport) and checked by hand in the browser.

### Built

- **Project:** Next.js 16 + TypeScript + Tailwind 4, PostgreSQL 16 + Drizzle migrations, pg-boss worker, next-intl (all strings in `messages/pl.json`), ESLint, CI workflow.
- **Design system from `brand/`:** tokens (dark default, light prepared), self-hosted Archivo variable font (wght + wdth axes), official logos unmodified (full / bez hasła / sygnet with minimum sizes), speed lines (eyebrows, loader), display/label/eyebrow type styles, 48 px touch targets, sign-in curtain respecting `prefers-reduced-motion`.
- **PWA shell:** manifest (JKN Motors / JKN, #0A0A0B, standalone, maskable icons), service worker with offline page, install guide (iPhone instructions, Android prompt).
- **Customer sign-in:** e-mail or phone in one field → 6-digit code (10 min, 5 attempts) and, by e-mail, a magic link; no passwords; no account enumeration; rate limits per identifier and IP; 90-day revocable sessions in httpOnly cookies.
- **Activation:** invite link (single use, 7 days) → confirm name → four consent toggles, all off by default (service reminders, marketing SMS, marketing e-mail, media use) → welcome + install guide. Invite status tracked (not sent / sent / opened / activated).
- **Staff sign-in:** e-mail + password (≥ 12 chars, breached-password check, argon2id) + mandatory TOTP (encrypted secret, replay protection), first-time enrollment with QR, invite acceptance, 30-day sessions, step-up 2FA for sensitive actions.
- **Roles and capabilities:** customer / employee / admin with the seven capability switches; checks live in server code (`src/server/authz`, domain services). Customers can't reach staff routes.
- **Team admin (Zespół):** invite employee (step-up 2FA), edit capabilities and role, deactivate (sessions revoked at once, record kept), reactivate, lost phone = revoke sessions + reset 2FA, resend invite; the last active admin can't be deactivated or demoted.
- **Settings:** typed sections for every setting in build spec §9/§12; `[BRAK]` values empty and flagged "do uzupełnienia"; changes audited.
- **Catalogue and templates:** service categories from `services.json`, 13 service actions with §5 intervals, 19 message templates from §6 and package §8.2 — seeded and viewable (editing in phase 1).
- **Messaging:** outbound queue (transactional with the data change), worker delivery, 3 retries with back-off, failed operational SMS → e-mail fallback, SMS part counting (GSM-7/UCS-2), branded HTML e-mail, in-app inbox for customers, failed sends counted on the staff home.
- **Audit log:** append-only (DB trigger), viewable by admins; consents append-only too.
- **Customer screens (shell):** Garaż, Terminy, Wiadomości (inbox), Konto (data, own consents, contact & directions, install guide, deletion request), Umów wizytę (contact until booking arrives).
- **Staff screens (shell):** Szukaj (today's counts), W warsztacie, Do kontaktu, Więcej, Profil, "+" menu with Nowy klient (minimal: details + automatic invite).
- **Tests:** 51 unit/integration tests (real PostgreSQL), 3 Playwright end-to-end scenarios.

### Assumptions made this phase
See `docs/assumptions.md` — notably A-01 (Cache Components off for a strict CSP), A-03 (own auth layer), A-05 (magic link needs a button press), A-08 (drafted catalogue explanations), A-09 (policy version "draft").

### Missing / next
- Real SMS, e-mail and push providers (Q4, Q5) — the app runs on fake providers.
- Legal texts and policy version (Q3); business phone, hours, legal data (Q1, Q2).
- Staging deployment in the EU (Q6) — the spec's phase-0 gate includes "EU staging deploy"; not done because hosting isn't chosen.
- Passkeys for staff (spec allows "TOTP **or** passkey"; TOTP done).

## Phase 1 — Digital service book: built (21.10.2026), pilot pending

**Exit gate (build spec §15):** "2-week pilot with 5–10 real customers; at least 90 % of pilot visits recorded in the app" — for the owner, once the app is deployed with real SMS/e-mail (Q4–Q6). What is verified now: spec scenarios 2, 3, 5 and 6 in `tests/e2e/phase1.spec.ts` (phone viewport), and the whole visit flow walked through by hand in the browser: check-in → diagnosis → approval → items → updates → quality check by a second person → handover → the customer's garage, car, visit and the signed-out short link.

### Built

- **Search and records:** one search box for name, phone, plate, VIN (last 6), company, accent-insensitive with trigram fuzzy matching; recently opened records; duplicate hints while typing.
- **New customer in under 3 minutes:** one multi-step form (search first → details → first car → consents on the staff phone handed to the customer); VIN check digit, NHTSA decode and camera VIN scan; miles converted to km; invite sent automatically. VIP with note (capability `customers.vip`).
- **Customer card and car page:** contact actions, consents, invite status, cars, communication log with the sender's name (sign-in messages hidden from staff), notes; car tabs History / Reminders / Recommendations / Photos / Data; mileage readings; archive.
- **Visits:** numbering JKN-YYYY-NNNN, statuses and transitions from `order-statuses.json`, assigned staff, ETA, customer request, status history. Rules enforced in `src/server/visits/rules.ts` and the services: **R1** scope approval (method, time, who), **R2** extra-work approval for items after approval, **R3** diagnosis video or written reason, **R4** quality check by someone other than the performers (admin override with reason), **R5** torque confirmation on flagged actions, **R6** parts shown or a reason, **R7** protection checklist before work, **R8** marketing use only with consent and plates covered. Closed visits lock; edits need `records.edit_closed` and a reason (audited). Past records (backfill, other workshops).
- **Service items:** catalogue or free text, kind, component, plain-language description, parts list, labour hours × rate or amount, parts, VAT, gross; performer and date; next due date/km pre-filled from the catalogue and turned into reminders; quick-add chips (most used); duplicate; draft autosave. Costs hidden without `costs.view`.
- **Recommendations:** severity, reason, due date/km, cost range; scheduled / declined (with reason) / done (closed by an item); shown to the customer with "Umów" and "Mam pytanie".
- **Media:** camera, video and gallery pickers; offline queue in IndexedDB with resumable tus uploads that continue when signal returns; private storage, sharp web sizes, optional FFmpeg MP4/HLS/poster; signed 15-minute URLs (HLS segments signed too); per-file flags (visible, plates covered, marketing OK with R8 checks), car cover photo; "Szybkie zdjęcie" from the "+" menu.
- **Progress updates:** text + photos/videos + stage (renovation steps too), notification choice (none / push + e-mail / SMS), internal notes; updates within 30 minutes produce one notification; the "new photos" text only when there are photos.
- **Notifications:** customer-facing status messages for the configured statuses, web push (VAPID) with an opt-in toggle in Konto, e-mail, SMS; short links (128-bit tokens, stored as HMACs, expire, click count) that open the exact screen; read-only view when signed out; nothing for another signed-in customer.
- **Customer app:** Garaż (one car opens directly), car page (hero, VIN tap-to-reveal, mileage update, "Teraz", upcoming dates with "Dlaczego to ważne", recommendations, searchable history with net/VAT for companies, photos, own nickname), visit page (timeline, ETA, team, feed, work done, summary), Terminy (read-only), push toggle. Recently opened pages readable offline; cache cleared at sign-out.
- **Wyślij SMS** (`sms.send`): from the customer card or the car page; templates or free text with `{imię}`, `{pojazd}`, `{link_do_auta}`, `{godziny}`; live counter of characters, parts and cost, "Bez polskich znaków", the no-marketing-consent warning, exact preview; the car link is appended; goes through the queue and the log; audited.
- **Admin:** catalogue editing (create, edit, archive/restore; intervals, season, torque, quick add, reminder template, "Dlaczego to ważne"); template editing per event and channel with placeholder checks, live preview on sample data, SMS counter, on/off and restore default; audit log search (text incl. before/after values, object, person, dates), paging and CSV export (step-up 2FA, export audited).
- **Forms:** keep typed values when the server rejects them and mark the fields in error (A-21).
- **Tests:** 82 unit/integration tests (real PostgreSQL), 7 Playwright end-to-end scenarios (phase 0 + phase 1).

### Assumptions made this phase
See `docs/assumptions.md` A-15 … A-28 — notably A-15 (strict R2), A-18 (FFmpeg optional), A-22 (sign-in messages hidden from staff), A-25 (short links and other accounts), A-26 (audit CSV with step-up 2FA).

### Missing / next
- FFmpeg isn't installed on the dev machine, so video transcoding (HLS, posters) is untested here; scenario 3's "plays on iPhone and Android" needs FFmpeg on the host (Q31).
- Real SMS / e-mail providers (Q4, Q5) and VAPID keys for real push in each environment.
- Owner review: strict R2 (Q30), drafted texts (Q29, Q33), service intervals (Q11).
- Staging deployment (Q6) — still open from phase 0.

## Phase 2 — Reminders and engagement: built (22.10.2026), gate pending

**Exit gate (build spec §15):** "the first real campaign sent to consenting customers; one month of reminder logs reviewed by the owner" — for the owner, once real SMS/e-mail providers are connected (Q4, Q5) and the app is deployed (Q6). What is verified now: spec scenarios 4, 7 and 8 at service level (`tests/integration/reminders.test.ts`, `campaigns.test.ts`) and in the app on a phone viewport (`tests/e2e/phase2.spec.ts`), plus a hand walkthrough in the browser: call list → outcome and dismissal; a campaign from draft to results; booking, question, RSVP, opt-out and data export as a customer; confirming and answering as staff.

### Built

- **Reminder engine** (`src/server/reminders/engine.ts`): states upcoming → due soon → due → overdue from the date or the projected mileage (pace from the last readings, 15 000 km/year with one reading), first notice at T−30 days / 1 000 km, second at T−7, overdue at T+14, then the call list only. Each step is recorded once per reminder (`reminder_notifications`, unique reminder + step) with its decision and reason (sent, skipped: no consent / no channel / snoozed / reported done / superseded, call list). Bundling within 30 days per car ("2 pozycje do sprawdzenia"), 1 reminder per customer per 7 days (later sends wait instead of being dropped), quiet hours and Polish holidays, channel choice per step and per the customer's preferences with a fallback, seasonal items roll to next season. Runs for one car after any change (job `reminders.vehicle`) and for every car daily at the configured time (`reminders.daily`, logged in `job_runs`).
- **VIP call-first:** a VIP's first notice goes to the call list, assigned to the VIP's contact person; the automatic message goes out after 3 working days, or at once when the call is logged as "Nie odbiera".
- **Do kontaktu** (staff): *Telefony* — due and overdue reminders, VIP calls, reminders no message can reach (no consent or channel) from their first notice, open urgent recommendations; VIPs first; call, pre-filled SMS, outcome (umówiony / oddzwonić with a date / nie odbiera / odmówił(a) with a reason), assign, snooze, dismiss with a reason; "Moje". *Prośby* — appointment requests (confirm a day and time: the reminders are booked, the customer gets the date with an .ics link and an SMS the day before), questions (one written answer, the customer is notified), "To już zrobione", deletion requests. *Problemy* — failed sends and bounced invites, "Załatwione".
- **Customer side:** Terminy with "Umów", "Przypomnij za miesiąc" and "To już zrobione"; booked visits with "Dodaj do kalendarza"; event invitations. **Umów wizytę** — car, what for (pre-filled from a reminder, recommendation or campaign), up to three days (morning/afternoon), note. **Wiadomości** — "Mam pytanie" with answers, the inbox with tappable links. **Konto** — notification channels per message type, push-marketing consent, own data as JSON, deletion request. Recommendations: "Umów", "Mam pytanie", "Nie teraz".
- **Campaign creator** (admin, Kampanie): five types; audience filters (VIP, account, customer type, makes, models, years, fuel, origin, service history, last visit, due within N days, event RSVPs) plus manual add/remove, saved groups, live count with skips by reason (consent, channel, 14-day gap, 2 per month) and five sample names; SMS editor with placeholders, the fixed opt-out line, counter, cost and "Bez polskich znaków"; block e-mail editor (heading, text, image with R8 checks, button, the customer's own car photo, divider) inside the branded frame, phone/desktop preview; push; tone check against avoided words; send now / at a time / every year; daily limit spreading sends over days, VIPs first; mandatory test send of the current version; "Wyślij" asks for 2FA again; pause, resume, cancel, duplicate; results (recipients, delivered, queued, failed, approximate e-mail opens, clicks, appointment requests within 30 days, visits after, opt-outs, SMS cost). Consents and caps are checked again at the moment of sending; an opt-out withdraws the consent and the person's queued campaign messages at once.
- **Events:** details (time, place with map link, description, photo, capacity including guests, guests per person, RSVP deadline, VIP-only or VIP early access); branded event page with "Będę" / "Nie dam rady", guests and car; waitlist with automatic promotion and a message; RSVP from the invitation link without signing in; guest list with "Na miejscu" and CSV; reminder to "Będę" guests on the last sending day before the event.
- **Reports** (admin): visits and gross turnover per month and per service category (from service records, not accounting), reminder → request → visit conversion, reminders due in 30 days by state, SMS parts and cost per month, campaign results, account activation, top customers with VIP candidates.
- **Klienci** (admin): list with search and filters (VIP, no consents, not activated), CSV export with 2FA again.
- **RODO tools:** consent history on the customer card, data export (admin: full; customer: own copy without staff notes or sign-in codes), anonymisation (2FA again; personal data removed, visit records kept for tax and warranty, media deleted, sessions and links ended, consent and audit records kept), retention job (media N months after the visit, customers N years after the last visit — settings).
- **Tests:** 112 unit/integration tests (real PostgreSQL), 11 Playwright end-to-end scenarios (phases 0–2).

### Changed on the way
- **R2:** an item added after the scope approval can be marked "W ramach zatwierdzonego zakresu" by the employee, on record (A-15 updated, Q30).
- FFmpeg installed on the dev machine (Gyan build via winget, `FFMPEG_PATH` in `.env`), so video transcoding now runs locally.
- In development the service worker no longer caches `/_next/static` (dev chunk URLs aren't content-hashed, so it served stale code).

### Assumptions made this phase
See `docs/assumptions.md` A-29 … A-52.

### Owner feedback (26.10.2026)
- Statuses: the team now sees "Prace zakończone" and "Auto oddane klientowi" (customers keep "Gotowe do odbioru" / "Wydane"); the status card leads to the quality check, the handover and, for a closed visit, "Przyjmij auto ponownie"; the car page says "Przyjmij auto" (or "Wydaj auto" when the work is finished) (A-53).
- R3: record the diagnosis video straight from the visit overview (camera or a recorded file, through the offline queue) (A-54).
- Layout: more space between sections, chips no longer take the eyebrow's spacing, done steps collapse, home tiles and recent records reworked.
- Motion: entrances, speed lines, underlines, button feedback, counting numbers, all off with reduced motion (A-55).

### Missing / next
- The exit gate itself needs real providers (Q4, Q5) and a deployment (Q6).
- Owner review: drafted reminder, event and question texts (Q33, Q34), campaign SMS without Polish letters by default (Q35), call-list behaviour for customers without consent (Q36).
- After phase 2 the build spec (§15) has **Release 2**, prioritised by the owner: online booking against bay capacity, online quote approval, threaded messaging, service book PDF, ratings and Google reviews, ownership transfer, plate blurring, CSV import, win-back automation, data export.

## Phase 3 — Release 2, part 1: online quotes and booking: built (29.10.2026)

The owner chose the first Release 2 items: **online quote approval** (package US-C06/C07, US-S04) and **online booking against bay capacity** (US-C03, US-S01, US-S08). Verified by `tests/integration/quotes.test.ts`, `booking.test.ts`, `tests/unit/booking.test.ts` and two phone-viewport scenarios in `tests/e2e/phase3.spec.ts`, plus a walkthrough of every staff and customer screen on a production build (status, errors, overflow at 375 px, formats).

### Built

- **Quotes:** "Wycena dla klienta" on the visit's Pozycje tab — the items, totals and chosen photos/video go to the customer as a quote (before R1), or extra work found later as an additional quote with a reason (R2: "Wycena dla klienta w aplikacji"). The customer sees it on the visit with Akceptuję / Odrzucam (with a note) / Mam pytanie; acceptance records R1/R2 (who, when, IP, device) and starts the repair; rejected extra work is not done and not billed and becomes a call-back. Items freeze while a quote waits; staff can record a phone decision or withdraw; versions and history; expiry at the daily run; new status "Wycena czeka na Twoją decyzję" (staff: "Wycena wysłana"); counts on Szukaj, a badge in W warsztacie. Pending and declined items stay out of totals, history, reports, reminders, campaign audiences and the R4/R6 checks; the quality check waits for pending extra work.
- **Booking:** capacity in half-days on 4 lifts + the bodywork bay (`src/lib/booking.ts`), skipping closed weekdays and public holidays. **Umów wizytę** offers free drop-offs (morning / afternoon) for the chosen kind of work and books at once (confirmation + day-before SMS); Terminy lists bookings with "Zmień termin", "Odwołaj" (until 24 h before) and calendar files; the request form stays as "Żaden termin nie pasuje?" and as the fallback while booking is off. **Terminarz** (W warsztacie → Terminarz): week strip with arrivals and load, the day by bay and half-day, bookings without a bay, cancelled ones; booking detail with Przyjmij auto (the visit links the booking), Zmień termin, Zmień stanowisko, Nie przyjechał, Odwołaj; admins close a bay or the workshop. Staff book from the car page. **Stanowiska** (admin): name, type, order, in use. Requests confirmed by staff take a bay too. "Dziś przyjazdy" on Szukaj.
- **Demo installation:** `docs/DEMO.md`, a demo workshop built through the app's services, `npm run demo:setup` / `demo:code` / `demo:start`, `DEMO_MODE` (A-64).
- **Tests:** 129 unit/integration tests, 13 Playwright scenarios (phases 0–3).

### Fixed during testing
- A production build opened over plain http on the local network loaded without scripts (https upgrade header) — now only sent over HTTPS (A-65).
- Quoted work showed as done ("Wymieniono", a performer) to the customer (A-59); US cars showed kilometres to their owners (A-66).
- Counting numbers could stay at 0 in a backgrounded tab; history created by the demo seed no longer floods the inbox; the bay type label repeated the bay's name.

### Owner request (29.10.2026)
- **W warsztacie** now answers "what is here and what is coming": cars being worked on, cars waiting on the premises with the reason, and all planned arrivals with the job, bay and time — sorted by arrival date, earliest or latest first, with missed arrivals flagged (A-67). Covered by an end-to-end scenario and integration tests.

### Owner feedback (02.11.2026)
- **Umów wizytę by services:** the customer ticks what the car needs (serwis / przegląd mechaniczny, oględziny przedzakupowe, wulkanizacja, klimatyzacja, naprawa powypadkowa, konwersja auta z USA, zabezpieczenie antykorozyjne, modyfikacje / tuning — several at once), the day and the hour the car comes, or "Jeszcze nie wiem — w godzinach 8:00–18:00", which can be set later in "Zmień termin". The category tabs, renovation and "zostaje u nas do…" are gone from the customer's screens; lengths and the bodywork bay are per service in Ustawienia (A-60, A-68). The request form, staff bookings, the Terminarz, the board, check-in prefill, calendar files and the reminder SMS follow the same model; old bookings were migrated (8:00 / 13:00).
- **R4:** the final quality check needs an experienced person (new capability "Kontrola jakości", default for employees, not for assistants), who may check their own work (A-69). Demo: an assistant account whose work Krzysztof checks.
- **"Prace zakończone"** = ready for pickup, not handed over; the status card now says so (A-70).
- **Archiwum** (W warsztacie → Archiwum): handed-over cars by date with search and month headings (A-71); the demo has each car's earlier visits.
- Also: the Zespół form lists every capability from one shared list (it used to drop unknown ones on save); hours read "8:00" everywhere; days too soon for the notice aren't shown as "brak miejsc".
- **Tests:** 136 unit/integration tests, 14 Playwright scenarios.

### Assumptions made this phase
See `docs/assumptions.md` A-56 … A-71.

### Missing / next
- Owner: booking weekdays (Q38) — online booking is off until set; lengths per service and the bodywork bay (Q39); rules (Q40); walk-ins and capacity (Q41); quote validity and texts (Q42, Q43); who counts as experienced for R4 (Q44).
- Remaining Release 2 items: threaded messaging, service book PDF, ratings and Google reviews, ownership transfer, plate blurring, CSV import, win-back automation.

## Release 1.0 — first production install (18.11.2026)

A read-only audit in nine dimensions (database design, portability, operations, extensibility, domain/staff/customer bugs, security, unfinished work) found 122 issues; the fixes are in commits d66d3bd … (see `git log`). Verified: 317 unit/integration tests, 14 Playwright scenarios, production build, `npm run db:check`, a real backup restored into another PostgreSQL cluster, a fresh install on an empty database, `npm run serve` with a killed worker restarted.

- **Install and operate:** [INSTALL.md](INSTALL.md) (Windows server, Cloudflare Tunnel, autostart), `npm run serve` supervisor, Stan systemu page, `/api/health`, staff banner, worker heartbeat and catch-up of missed daily runs.
- **Portability:** `npm run db:backup` / `db:restore` (database incl. queued jobs + all media, manifest, `SESSION_SECRET` fingerprint check), nightly backups with retention, `db:migrate` checks UTF8, refuses a newer database and edited migrations; `npm run db:check` in CI; tests refuse a database not named `*_test`.
- **Messaging:** SMTP and SMSAPI.pl providers; on a live install without a provider nothing is marked sent (Do kontaktu → Problemy says why), no secrets in logs, secret messages redacted after delivery, switched-off templates really off.
- **Team:** invite link + QR shown to the admin, Reset dostępu, `npm run admin:reset`, password change in Profil.
- **Fixes:** reminders (chronology, renewal cycles — migration 0009, booked reminders, robust daily run), backfill items dated by the visit, item draft autosave, retention no longer deletes freshly added history (and is off until the owner decides, Q17), activation keeps counter consents, confirmed request dates can be cancelled/moved, RODO export/anonymisation cover bookings and quotes, cost visibility in quotes, security (open redirect, spoofable client IP, https/LAN redirect, rate limits, media content types, push endpoints).
- **Extensibility:** [EXTENDING.md](EXTENDING.md); exhaustiveness tests for statuses, capabilities, settings fields, booking services, error codes, queues, personal-data tables, routes.
- **Dependencies:** Next.js 16.4.6 (security). Known: `npm audit` reports picomatch (ReDoS) through next-intl's file watcher, used only at build/dev time; no fixed version exists yet.

### Server operations (19.11.2026, still version 1.0.0)

Commit 4fc20c3; installed on the workshop's Windows 11 PC from `feature-builder` around 19.11.2026 and live with real customers since. Address `https://jknmotorsapp.com` through Cloudflare Tunnel → `http://127.0.0.1:3000` (Q45 answered).

- **Maintenance page:** the supervisor (`npm run serve`) owns the public port and answers "Trwa aktualizacja / We're updating" (Polish, then English; HTTP 503) while the app starts, restarts, can't start or is in maintenance mode; the service worker shows it on phones while the PC is off; optional Cloudflare Worker in `deploy/cloudflare/` (Q47–Q49).
- **Control:** `npm run control -- status|restart|maintenance on/off|wait-ready` through files in `run/`, no network port.
- **Panel techniczny** (Więcej → Administracja): tabs **Stan** and **Kopie zapasowe** — backup folder, count, time and a second copy ("Kopia dodatkowa") set in the app (2FA again, folder write test), download with 2FA and audit, restart button (2FA, audited) (Q50, Q52, Q54).
- **Windows scripts** (`scripts/windows/`): `setup.ps1` (idempotent install, `-DryRun`), `restart-app.ps1`, `status-app.ps1`, `update-app.ps1`, autostart task "JKN Motors" as SYSTEM, desktop shortcuts (Q56, Q57).
- **Tests:** baseline before 1.1.0: typecheck, lint and 395 unit/integration tests green.

### Missing / next
- The owner dashboard and revenue-share module requested on 19.11.2026 was designed but **not built** (HANDOFF.md, Q71).

## Release 1.1.0 — owner feedback 26.11.2026

The owner's feedback after the first live week, with his decisions of 26.11.2026 (A-72 … A-94). Built in two waves of parallel packages on `feature-builder`; the database is updated in place by `update-app.ps1` (migrations `0010_feedback_schema.sql`, `0011_feedback_data.sql`), no data is lost.

### Built

- **Zlecenia and numbering (F10–F12):** the numbered stay of a car is a "zlecenie", shown as "Zlecenie nr 15/2026"; pozycje and bookings ("wizyta") keep their names (A-72). Numbers N/RRRR per Warsaw year from live check-ins; historic entries get none ("Wpis historyczny"); existing zlecenia renumbered once, old numbers kept, searchable and shown as "dawniej …" (A-73).
- **Several pozycje at once (main priority):** one "Dodaj pozycje" form with catalogue multi-select and own lines, 1–30 per save, all or nothing, draft on the device (A-78); the historic entry on one screen with date, workshop, mileage and pozycje, "Zakończ wpis historyczny" below the pozycje with a confirm (A-81).
- **Reasons and rules:** no reason when adding pozycje to a closed zlecenie or for any change on a historic entry; one R2 choice per save, "W ramach zatwierdzonego zakresu" preselected (A-79). R5 torque optional unless `checklists.torqueRequired` is on (A-80). Next due values from the car's effective interval, Warsaw day (A-82).
- **Prices (F4):** 0 zł is never shown to customers; quotes without any amount can't be sent; staff see "bez ceny" (A-83).
- **Owner of a car (F6):** admin-only "Odepnij od klienta (sprzedane)" and "Przypisz do klienta" (2FA again), ownership history with end reasons, "Wcześniejsze auta" on the customer card, ownerless cars in the search, attach from the new-customer flow, RODO export of former cars (A-84, A-85).
- **Per-car intervals (F7):** "Interwały serwisowe" on the car's Dane tab, `/pojazdy/[id]/interwal`, "Przelicz bieżący termin" (A-86).
- **Mileage question (F8):** job "Pytania o przebieg", templates, link page without sign-in, `/garaz/przebieg`, Konto preference, hardened customer mileage input — **off** until the admin switches it on (A-87, A-88).
- **Check-in (F9):** `/przyjecie` picker; the "+" → "Przyjmij auto" bug fixed; visible errors, thousands separators, missed bookings attached, "Połącz ze zleceniem", loading feedback on navigation (A-89). New versions detected while the app is open, forms keep typed values across an update or a dropped connection (A-90).
- **Workshop view (F13):** employees without "Biuro" land on **Zadania**, see first names only, simplified order screen (Zadanie · Pozycje · Zdjęcia i postęp · Kontrola) and car screen, no customer search and no creating customers or cars; office-only screens guarded on the server (A-74 … A-77). Team presets Warsztat / Asystent / Biuro; existing employees migrated (A-76).
- **Logo** centred in every header; service worker `jkn-v6` (A-91).
- **Deployment:** `update-app.ps1` pre-checks before any downtime, one update at a time, upstream branch, `-DryRun` with fetch and plan, fix-forward guidance; optional `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`; INSTALL.md §12 and EXTENDING.md (live-database migration rules, releasing) rewritten (A-92 … A-94).
- **Version** 1.1.0. Release notes for the owner and staff, in Polish: [releases/1.1.0.md](releases/1.1.0.md).

### Verified
- Per package: `npm run typecheck` and `npm run lint` clean; the full unit/integration suite green on each package's own test database — last runs 61 files, **529 tests** (baseline 395). New: `feedback-migration` (runs the shipped `0011` SQL on pre-release-shape data, twice), `items-batch`, `customer-prices`, `vehicle-ownership`, `vehicle-intervals`, `mileage-requests`, `check-in`, `workshop-view` and unit tests for intervals, batch logic, money, tasks, form input, action errors, the service-worker build message, the actions key.
- `npm run db:check`: journal, SQL and snapshots agree (12 migrations).
- `update-app.ps1 -DryRun` on the dev copy; all `scripts/windows` files parse in PowerShell 5.1.
- A review of the release found layout, privacy and robustness issues; their fixes are in the code: the batch form's chips bar and "bez ceny" total, shared batch drafts, the upload tray above the sticky action bars, the update banner's space, leftover "wizyta" wording, mileage questions on a change of owner, historic entries credited to the owner at that date, former owners not seeing the new nickname or plate, changed batch resends refused, separators in every mileage field, search actions surviving a network failure, and the update lock released before the final prompt. The suite has to be re-run over the merged tree.

### Not yet verified
- No production build, no browser check and **no Playwright run** for 1.1.0 yet. New specs to run: `check-in-mobile`, `historic-entry`, `mileage-intervals`, `ownership`, `prices`, `workshop` (and the updated `phase0`, `phase1`); 375 px checks of the batch form, the sticky bars, `/zadania`, `/przyjecie`, the owner and interval cards.
- The new `update-app.ps1` has not had a real (non-dry) run; its first real use is the update after 1.1.0. A rehearsal as Administrator on a second folder is recommended.

### 1.1.1 – 1.1.2 (30.11.2026)
- 1.1.1: own pozycje open right under "+ Wpisz własną pozycję" (above the catalogue search), newest first, with focus; Enter adds the next one (e2e `historic-entry`).
- 1.1.2: `/logowanie` shows staff a full-width "Logowanie dla zespołu" button with a hint (the customer form never sends staff a code); desktop shortcut "JKN Motors - aktualizacja" (setup.ps1, or added once by update-app.ps1) and `aktualizuj-aplikacje.cmd` in the app folder (e2e `phase0` green).

### Missing / next
- "Zmień datę wpisu" for historic entries (Q70); owner dashboard and revenue shares (Q71).
- After the update the admin checks Zespół, Do kontaktu assignments, the mileage-question templates and cars archived as sold — see the release notes.
- Owner questions Q59–Q70 (Q58 answered: no paper numbers, 2026 starts at 1/2026).

## Release 1.2.0 — owner feedback 15.12.2026

The owner's notes after testing with a customer (A-95 … A-106, Q72 … Q75). The database is updated in place by `update-app.ps1` (migrations `0012_feedback_1_2_schema.sql`, `0013_feedback_1_2_data.sql`), no data is lost.

### Built
- **Statuses:** "Diagnoza w toku" and "Kontrola jakości" switched off by default (`workflow`), the customer timeline shows przyjęte → w naprawie → do odbioru → wydane; "Prace zakończone" straight from the repair (A-95). R6 optional, off (A-101).
- **Do kontaktu → Telefony:** "Do zadzwonienia" / "Zaplanowane"; "Nie odebrał" keeps the callback date; the saved message says when the row comes back (A-96). "Kto się zajmuje" explained (A-97).
- **Check-in and arrivals:** a confirmed request date is linked at check-in (also an early arrival), planned arrivals keep it until the car is checked in, "Połącz ze zleceniem" on the request (A-98). W warsztacie: "Gotowe do wydania" (A-106).
- **Intake protocol:** jazda próbna, mycie, stare części, auto brudne, notes — at check-in and on the zlecenie (audited), for the mechanic, at handover and for the customer, printable for signature at `/wizyty/[id]/protokol` (A-100).
- **Prices:** "od–do" ranges and "koszt szacunkowy" per pozycja, in the forms, totals, quotes (also `{kwota}`) and the customer views (A-102).
- **Messages:** "Gotowe do odbioru" also by SMS (`notifications.readySms`), texts without "pokażemy części"; "Dziękujemy za wizytę" opens Terminy (A-99, A-104).
- **Customer:** no "Inne" label, "Wykonał(a): …", the unread badge refreshes and new messages are marked (A-105). "Dywaniki ochronne" instead of "Rękawiczki" (A-103).
- **Version** 1.2.0. Release notes in Polish: [releases/1.2.0.md](releases/1.2.0.md).

### Second round, owner feedback 22.12.2026 (still 1.2.0, no migration)
- **Quote accepted → the car waits:** back to "Auto przyjęte" with R1 recorded, next step "Rozpocznij naprawę" (A-107). **The office is told** by e-mail and push (`notifications.officeQuoteAccepted`, Profil → push on this device; new `src/server/notify/staff.ts`) (A-108).
- **W warsztacie → Wyceny** (`/warsztat/wyceny`): waiting and accepted-to-plan quotes; the dashboard tile opens it (A-109).
- **Booking a customer who called:** "Umów wizytę" on the car's page also with the Terminarz off, and in the office [+] menu (`/terminarz/umow`) — a confirmed date in the customer's name (`bookDateForCustomer`) (A-110).
- **Another date than asked for:** "Proponujemy inny termin" messages, "Pasuje mi" in Terminy, the state for staff (A-111). New templates `appointment_proposed`, `quote_accepted_office` (added by `db:seed` on update).
- **Customer:** one "Umów wizytę" instead of one per reminder; from a car's page it books that car with what is due (A-112).

### Data-security pass (22.12.2026, no change in behaviour)
- Office-only in the service, not only on the page: the Wyceny board and booking by phone; the vehicle page's next confirmed date takes the actor; no amount in the office "wycena zaakceptowana" message for staff without costs.view (the seed upgrades the first 1.2.0 text, `LEGACY_TEXTS`); .ics line breaks escaped; `npm audit fix` (no breaking upgrades) (A-113).

### Verification
- Passed (22.12.2026, after both rounds and the security pass): `npm run typecheck`, `npm run lint`, `npm run db:check` (14 migrations agree; nothing to generate), `next build`, all 278 unit tests, the whole `npm test` on PostgreSQL 16.16 (561 passed, 1 skipped: migrations `0012`/`0013` applied to a fresh database) and all 34 Playwright scenarios (`npm run test:e2e`).
- Tests brought up to date with the 15.12 changes: integration (early arrival offers the booking ahead, no price range is `grossMax: null`, new "Gotowe do odbioru" text and quality checklist, a date not linked at check-in stays in planned arrivals) and e2e (check-in labels "Przyjęcie z umówionego terminu", "Nie łącz z tym terminem").
- Tests updated: `resetDb()` keeps the full process (`workflow` row) for the existing specs, `useSimpleFlow()` for the new default; new unit tests (simple flow, price ranges, requested dates, the accepted-quote next step) and integration tests of the simple process with the intake protocol, quotes waiting after acceptance, the office notification, a proposed date and a date booked by phone.

### Missing / next
- Owner questions Q72–Q77; Q70, Q71 still open.
