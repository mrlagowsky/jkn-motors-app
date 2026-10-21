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

## Phase 2 — Reminders and engagement (next)
Reminder engine and schedule (states, mileage projection, quiet hours, caps), VIP call-first, staff call list ("Do kontaktu"), appointment requests, campaign creator, events and RSVP, reports, RODO tools. Exit gate: the first real campaign sent to consenting customers; one month of reminder logs reviewed by the owner.
