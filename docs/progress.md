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

## Phase 1 — Digital service book (next)
Customers and cars (search, VIN scan/decode, VIP, consents on the staff phone), visits and service items with rules R1–R8, recommendations, media pipeline (resumable upload, offline queue, transcoding), progress updates and notifications, quality check and handover, past records, customer garage/car/visit/history screens, custom SMS, catalogue and template editing, audit log search/export.
