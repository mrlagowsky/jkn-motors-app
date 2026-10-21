# Assumptions

Everything the build relies on that the owner has not confirmed. `[PROPOZYCJA]` items come from the specs and are built as configurable defaults; `A-xx` items are technical decisions made by the builder. Update this list every phase.

## Technical decisions

| ID | Decision | Why | Revisit if |
|---|---|---|---|
| A-01 | Next.js **Cache Components are off**; every page renders per request. | The spec requires a strict CSP; Next.js applies CSP nonces only to dynamically rendered pages, and a prerendered static shell can't carry a nonce. Every screen is per-user anyway. | Next.js ships nonce support for Partial Prerendering (Cache Components becomes mandatory in the next major). |
| A-02 | CSP: `script-src 'self' 'nonce-…' 'strict-dynamic'`; `style-src 'self' 'unsafe-inline'`. | Scripts are locked down; inline *style attributes* (React `style` props, Tailwind arbitrary values) can't execute code. | A style-injection concern appears. |
| A-03 | Own session layer instead of Auth.js. | Staff need password + mandatory TOTP + step-up 2FA for sensitive actions; customers need SMS codes with attempt limits. Auth.js covers neither cleanly. Sessions are server-side rows (revocable at once); cookies hold random tokens, the DB stores HMACs. | — |
| A-04 | pg-boss (jobs in PostgreSQL) rather than BullMQ/Redis. | One fewer service to run and back up; enqueueing happens in the same DB transaction as the data change (transactional outbox). | Job volume outgrows PostgreSQL (unlikely for one workshop). |
| A-05 | Magic links open a page with a "Zaloguj się" button instead of signing in on GET. | E-mail security scanners pre-open links; a GET sign-in would burn the one-time token. | — |
| A-06 | Customer sign-in never reveals whether an account exists (same response for unknown e-mails/phones). | Account enumeration. | — |
| A-07 | Customers who sign in with a code before using their invite finish activation in-app (`/aktywacja/dokoncz`). | Lost or expired invite e-mails must not block anyone. | — |
| A-08 | "Dlaczego to ważne" texts in the service catalogue are drafts written by the builder. | The spec asks for them but doesn't give them. | Owner rewrites them (they're editable). |
| A-09 | Consent records store `policy_version = "draft"` until the admin sets a version in Ustawienia → Teksty prawne. | Policy version is [BRAK]; consents must still be recorded. | Lawyer delivers the privacy policy. |
| A-10 | HIBP breached-password check fails open (logs a warning) if the service is unreachable. | An outage must not lock staff out. | Policy prefers fail-closed. |
| A-11 | Customer data deletion request is a mailto link to biuro@ in phase 0. | RODO tools (anonymise/delete, export) are phase 2 per build spec §15. | — |
| A-12 | Demo data lives on the reserved `.test` domain and `+486000001xx` numbers and is removed with `npm run db:demo:remove` (the only code path allowed to delete consent rows). | Spec §11: demo data "removable with one command". | — |
| A-13 | Phone validation uses libphonenumber's compact metadata (validates by length per country). | Small client bundle; Polish numbers are the norm. | False positives appear. |
| A-14 | `next-intl/plugin` is not used; `next.config.ts` sets the `next-intl/config` alias itself (Turbopack + webpack fallback). | Importing the plugin loads `@swc/core`, whose native addon is extracted at runtime and blocked by Windows Smart App Control on the dev machine, so `next dev` could not start. The alias is the plugin's only effect for this app. | We adopt next-intl's experimental message extraction/catalogs (then the plugin is required), or a next-intl upgrade changes how `next-intl/config` is resolved. |
| A-15 | **R2:** items entered before the scope approval form the quote. After approval, *every* new item needs its own approval (method + time), with no "covered by the approved scope" shortcut. | Package R2 says literally "adding an item after acceptance = a new extra quote needing consent". | Mechanics find it heavy when entering the agreed work during the repair (Q30). |
| A-16 | A failed quality check sends the visit back to "Naprawa w toku" and is kept on the visit. | The spec only defines the pass; the work must be fixed before another check. | — |
| A-17 | **R8 plates:** "Tablice zasłonięte" is a manual confirmation on each photo; there is no automatic blurring. | Automatic plate blurring is release 2 (build spec §15). | — |
| A-18 | FFmpeg is optional. Without it, videos are stored and played as uploaded (no MP4/HLS conversion, no poster) and staff see "Wideo bez konwersji". | The dev machine and the future host may not have it; uploads must never be lost. | Hosting is chosen (Q6, Q31). |
| A-19 | "Mam pytanie" on a recommendation opens an e-mail to biuro@ with the item as subject. | Two-way messaging is phase 3. | — |
| A-20 | Customer **Terminy** lists upcoming reminders read-only; "Umów" opens the contact screen. | Appointment requests are phase 2. | — |
| A-21 | Forms keep what was typed when the server rejects it (React's automatic form reset is skipped; the form resets only on success). Before the page hydrates, forms still post to the server. | Losing a long handover summary or a new customer's details on one validation error is unacceptable on a phone. | — |
| A-22 | Staff never see the text of sign-in codes, magic links or invites in a customer's communication log ("Treść ukryta"). | Otherwise an employee could sign in as the customer. | — |
| A-23 | A progress update **without photos** notifies with "Mamy nowe informacje z prac przy {pojazd}." (template `progress_note`); "Nowe zdjęcia z prac…" (spec §6) is used only when photos or videos are attached. | The spec text would promise photos that aren't there. | Owner prefers one text (both are editable). |
| A-24 | One-to-one SMS: at most 6 parts; the car's short link is appended when the text has no `{link_do_auta}`; free text is recorded as template `custom_free`; it is an operational message, so missing marketing consent shows the warning but does not block. Two starter templates (`custom_please_call`, `custom_question_answered`) are drafts. | Spec §6: every SMS ends with a link or the phone (phone is [BRAK]); the warning is "for service matters only". | Q33. |
| A-25 | A car or garage short link (from a one-to-one SMS) opened while signed out shows the car's current visit read-only, or a sign-in note when the car isn't in the workshop. A *different* signed-in customer sees nothing from any short link. | Spec §6 gives the read-only view to someone *not signed in*; scenario 5 requires isolation. | — |
| A-26 | Audit log CSV: UTF-8 with BOM, `;` separators (Excel in Polish locale), at most 50 000 rows, cells never start a formula; it asks for 2FA again and the export itself is audited. | A bulk copy of personal data, like other sensitive admin actions. | — |
| A-27 | Template editing: the placeholders an admin may use come from the built-in text (an edit can't widen them); `{link}` and `{kod}` can't be removed; sign-in and invite templates can't be switched off; "Przywróć domyślną treść" restores the built-in text. | Spec §9 "preview and placeholder checks"; a broken sign-in message would lock customers out. | — |
| A-28 | Archiving a catalogue action hides it from new items and quick add; existing items and reminders keep their own copy of name and dates. | History must not change when the catalogue does. | — |

## [PROPOZYCJA] defaults in use

All are editable in **Administracja → Ustawienia** unless noted.

| Area | Default | Source |
|---|---|---|
| Roles | 3 roles (customer / employee / admin) + per-employee capabilities | Build spec §2 |
| Capabilities | New employee: all except `records.edit_closed`. Assistants and video operator: also without `costs.view` / `costs.edit` (presets in the Zespół form) | §2 |
| Bartek | Demo seed makes him an employee with **all** capabilities (not a second admin) | §2, open question |
| Sessions | Customer device session 90 days; staff 30 days; step-up 2FA valid 10 min | §3, §14 |
| Codes | 6 digits, 10 minutes, 5 attempts; activation link 7 days | §3 |
| Rate limits | Sign-in requests: 5 per identifier / 30 per IP per 15 min; code attempts 30 per IP per 15 min; staff password 10 per e-mail / 50 per IP per 15 min (in code) | §14 ("rate-limited per phone, email and IP") |
| Reminders | First notice 30 days / 1 000 km before; second 7 days; overdue +14 days; 15 000 km/year when only one reading; bundle window 30 days; VIP call 3 working days; snooze 30 days; daily run 08:00 | §5 |
| Quiet hours | Mon–Sat 09:00–19:00 Europe/Warsaw, never on Polish public holidays | §5 |
| Caps | 1 reminder per customer per 7 days; marketing ≥ 14 days apart, ≤ 2 per month; campaigns 20 customers/day; progress updates bundled within 30 min | §4, §5, §7 |
| Statuses that notify the customer | `checked_in`, `waiting_parts`, `ready` | §4 |
| Service intervals | Oil 12 m / 15 000 km; brakes check 12 m / 15 000 km; brake fluid 24 m; cabin filter 12 m; air filter 24 m / 30 000 km; timing, coolant, plugs, gearbox oil: no default; anticorrosion check 12 m (Sep 1 – Oct 31); underbody wash Mar 15 – Apr 30; pre-track check Mar 1–31; technical inspection: reminder only | §5 — to confirm with Bartek and Kuba |
| Torque (R5) flag | On for brake items and the pre-track check | §4 |
| Quality checklist (R4) | 7 items (torques, leaks, fluids, warning lights, test drive, replaced parts set aside, car clean) — builder's draft | §4 "admin-configured checklist" |
| Intake checklist (R7) | Seat covers, steering-wheel film, gloves | Package R7 [FAKT] |
| VAT | 23 % | §4 |
| SMS | Keep Polish letters in one-to-one messages by default | §6 |
| Visibility | VIP label hidden from customers | §9 |
| Links | Read-only item links 30 days; shared service book 14 days | §6, §8 |
| Media | Signed URLs 15 min; video ≤ 5 min and ≤ 2 GB | §4, §14 |
| Retention | Media 24 months after visit close; records anonymised 5 years after last visit | §14 |
| Theme | Dark by default; light theme tokens prepared, not yet exposed | Package §3.4 |
| Motion | Red-and-black curtain only between sign-in and the first screen; skipped with reduced motion | §13 |
| Email | Dark header with white logo, light body | §13 |
| Templates | Texts from build spec §6 and package §8.2, "Ty" form | §6 |
| Subdomain | `app.jknmotors.pl` | Package question 9 |
