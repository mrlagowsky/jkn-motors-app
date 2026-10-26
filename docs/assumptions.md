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
| A-11 | ~~Deletion request as a mailto link~~ — replaced in phase 2: Konto → "Poproś o usunięcie danych" creates a request in Do kontaktu; an admin anonymises the customer from the card (A-47). | — | — |
| A-12 | Demo data lives on the reserved `.test` domain and `+486000001xx` numbers and is removed with `npm run db:demo:remove` (the only code path allowed to delete consent rows). | Spec §11: demo data "removable with one command". | — |
| A-13 | Phone validation uses libphonenumber's compact metadata (validates by length per country). | Small client bundle; Polish numbers are the norm. | False positives appear. |
| A-14 | `next-intl/plugin` is not used; `next.config.ts` sets the `next-intl/config` alias itself (Turbopack + webpack fallback). | Importing the plugin loads `@swc/core`, whose native addon is extracted at runtime and blocked by Windows Smart App Control on the dev machine, so `next dev` could not start. The alias is the plugin's only effect for this app. | We adopt next-intl's experimental message extraction/catalogs (then the plugin is required), or a next-intl upgrade changes how `next-intl/config` is resolved. |
| A-15 | **R2:** items entered before the scope approval form the quote. After approval, every new item needs its own approval (method + time) — or, since phase 2, the employee marks it **"W ramach zatwierdzonego zakresu"**, recorded with who and when. That option exists only for R2, never as the scope approval itself (R1). | Package R2: "adding an item after acceptance = a new extra quote needing consent"; entering the agreed work item by item during the repair must not look like extra work. | The owner wants a second person to confirm "in scope", or drops the option (Q30). |
| A-16 | A failed quality check sends the visit back to "Naprawa w toku" and is kept on the visit. | The spec only defines the pass; the work must be fixed before another check. | — |
| A-17 | **R8 plates:** "Tablice zasłonięte" is a manual confirmation on each photo; there is no automatic blurring. | Automatic plate blurring is release 2 (build spec §15). | — |
| A-18 | FFmpeg is optional. Without it, videos are stored and played as uploaded (no MP4/HLS conversion, no poster) and staff see "Wideo bez konwersji". The dev machine has it since phase 2 (`FFMPEG_PATH`). | The future host may not have it; uploads must never be lost. | Hosting is chosen (Q6, Q31). |
| A-19 | ~~"Mam pytanie" as an e-mail~~ — replaced in phase 2: it opens Wiadomości with the question pre-filled; staff answer once in writing (A-45). | — | — |
| A-20 | ~~Terminy read-only~~ — replaced in phase 2 by appointment requests (A-39). | — | — |
| A-21 | Forms keep what was typed when the server rejects it (React's automatic form reset is skipped; the form resets only on success). Before the page hydrates, forms still post to the server. | Losing a long handover summary or a new customer's details on one validation error is unacceptable on a phone. | — |
| A-22 | Staff never see the text of sign-in codes, magic links or invites in a customer's communication log ("Treść ukryta"). | Otherwise an employee could sign in as the customer. | — |
| A-23 | A progress update **without photos** notifies with "Mamy nowe informacje z prac przy {pojazd}." (template `progress_note`); "Nowe zdjęcia z prac…" (spec §6) is used only when photos or videos are attached. | The spec text would promise photos that aren't there. | Owner prefers one text (both are editable). |
| A-24 | One-to-one SMS: at most 6 parts; the car's short link is appended when the text has no `{link_do_auta}`; free text is recorded as template `custom_free`; it is an operational message, so missing marketing consent shows the warning but does not block. Two starter templates (`custom_please_call`, `custom_question_answered`) are drafts. | Spec §6: every SMS ends with a link or the phone (phone is [BRAK]); the warning is "for service matters only". | Q33. |
| A-25 | A car or garage short link (from a one-to-one SMS) opened while signed out shows the car's current visit read-only, or a sign-in note when the car isn't in the workshop. A *different* signed-in customer sees nothing from any short link. | Spec §6 gives the read-only view to someone *not signed in*; scenario 5 requires isolation. | — |
| A-26 | Audit log CSV: UTF-8 with BOM, `;` separators (Excel in Polish locale), at most 50 000 rows, cells never start a formula; it asks for 2FA again and the export itself is audited. | A bulk copy of personal data, like other sensitive admin actions. | — |
| A-27 | Template editing: the placeholders an admin may use come from the built-in text (an edit can't widen them); `{link}` and `{kod}` can't be removed; sign-in and invite templates can't be switched off; "Przywróć domyślną treść" restores the built-in text. | Spec §9 "preview and placeholder checks"; a broken sign-in message would lock customers out. | — |
| A-28 | Archiving a catalogue action hides it from new items and quick add; existing items and reminders keep their own copy of name and dates. | History must not change when the catalogue does. | — |
| A-29 | **Reminder steps:** each step (first, second, overdue, VIP call) is recorded once per reminder with its decision. When the engine first sees a reminder already past several steps (e.g. created late), only the latest step is sent; earlier ones are recorded as "superseded". | Spec §5: "each step of each reminder is sent at most once"; a late reminder must not fire three messages at once. | — |
| A-30 | **Reminder cap:** a reminder that would break "1 per customer per 7 days" waits until the 7 days are up (then quiet hours apply) instead of being dropped. | A due date must not be lost because another car was reminded last week. | — |
| A-31 | **Reminder channels:** first notice SMS + e-mail (spec §15 scenario 4), second notice push + e-mail, overdue SMS; each limited to channels the customer has (and hasn't switched off). If none of a step's channels is left, the first available other channel is used. | Spec §5 names the steps; channels per step beyond the first are not given. | Owner wants other channels per step. |
| A-32 | **VIP call outcomes:** "Umówiony" books the reminder; "Oddzwonić" hides the row until the date; "Odmówił(a)" (reason required) dismisses it; "Nie odbiera" lets the automatic message go at once. With no outcome, the message goes after 3 working days. | Spec §5 lists the outcomes but not their effect on the automatic message. | — |
| A-33 | **Seasonal items** (anticorrosion check, underbody wash, pre-track check) are due at the next season start; when a season passes unbooked the reminder is closed ("season_passed") and a new one is made for next year. | Spec §5 gives season windows, not what happens after. | — |
| A-34 | Customers **without consent or without a channel** appear on the call list from the reminder's first notice (when a message would have gone), not only once it is due. | Spec §5: without consent "the reminder shows in the app and on the staff call list only". | Q36. |
| A-35 | **Notification preferences** (Konto): every channel is on until the customer switches it off; preferences only narrow channels, consents still decide whether reminders and offers may be sent at all. Sign-in codes and invites ignore preferences. | Spec §6 asks for per-type channels; switching off must never be needed to stay safe. | — |
| A-36 | **Campaign one-channel order:** push → e-mail → SMS (cheapest first); "Wszystkie zaznaczone kanały" sends on each. | Spec §7 asks for a choice but not the order. | — |
| A-37 | **Campaign caps** (14 days apart, 2 per month) count marketing messages sent or waiting (not cancelled ones); a capped customer is skipped with the reason, not delayed. Consents and caps are checked again at send time; a message whose consent is gone is cancelled. | Spec §4/§7; a campaign arrives on time or not at all. | — |
| A-38 | **Campaign SMS without Polish letters by default** ("Bez polskich znaków" on, per campaign). | One Unicode part holds 70 characters instead of 160, which multiplies the cost across an audience; spec §6 keeps Polish letters only for one-to-one SMS. | Q35. |
| A-39 | **Appointment requests:** up to three preferred days, morning or afternoon; staff confirm one day and time; the customer gets the date with an .ics link; a new date replaces the earlier reminder. No bay calendar. | Spec §8 (requests); online booking against bay capacity is Release 2. | — |
| A-40 | **Reminder before a visit:** 10:00 the day before ("Jutro o…", package text); when the day before has no sending (Sunday, a holiday) it goes at 10:00 on the last sending day before, naming the day ("W poniedziałek 26.10 o…", template `appointment_reminder_ahead`). Event reminders follow the same rule with day-neutral texts. | Quiet hours would otherwise move a Monday reminder to Monday 9:00 — the visit itself. | — |
| A-41 | **Opt-out link** asks for one tap ("Wypisz mnie") before withdrawing the consent; it works without signing in and withdraws the consent for that channel only. | E-mail scanners pre-open links (as A-05); spec §7 "opt-out withdraws consent at once" — at once after the tap. | — |
| A-42 | **E-mail images in campaigns** use signed URLs valid 400 days; opens are counted with a signed 1×1 pixel in campaign e-mails only and shown as approximate. | E-mails are opened weeks later; open tracking is unreliable by nature. | — |
| A-43 | **Yearly campaigns** re-run on the same day each year with a fresh audience and the same content; content can only change in a draft, so a new text means "Zrób kopię" (with its own test send). | Spec §7 "every year" scheduling; what was tested is what goes out. | — |
| A-44 | **VIP early access** to events: until the set time only VIPs receive the invitation and may RSVP; the others are invited when it ends. | Spec §7 lists VIP early access without mechanics. | — |
| A-45 | **Questions** get one written answer from staff (the customer is notified); a follow-up is a new question. | Threaded messaging is Release 2. | — |
| A-46 | **Customer CSV** (Klienci) and **data export** of a customer ask for 2FA again and are audited; the customer's own export leaves out staff notes and the text of sign-in messages. | Bulk or full copies of personal data, like A-26. | — |
| A-47 | **Anonymisation** keeps visits, items, costs and mileage (tax, warranty) without personal data; deletes media files; ends sessions, links and push subscriptions; keeps consent and audit records (legal proof). Only an admin does it, with 2FA again. | Spec §14 "anonymise, keeping what the law requires". | Lawyer's view (Q3, Q17). |
| A-48 | **Retention job** runs nightly with the maintenance job (03:15): media N months after the visit closed, customers N years after the last visit (settings; empty switches a rule off). | Spec §14. | — |
| A-49 | **Reports** are computed from service records (gross amounts of items), not accounting; "visit after a reminder" means a visit within 90 days of a sent reminder. | Spec §10 "basic reports". | — |
| A-50 | The **daily reminder run time** (setting) takes effect when the worker restarts; the worker also creates any missing job queues at start. | pg-boss schedules are registered at start-up. | — |
| A-51 | The customer **inbox** hides messages that are scheduled for later or were cancelled; staff see them in the card's log marked "Zaplanowane na …" / "Anulowane". | A customer shouldn't read tomorrow's reminder today. | — |
| A-52 | Reminder e-mail and push texts, event, waitlist, question-answer and appointment e-mail texts are builder's drafts in the package's tone (editable in Szablony). | The package gives SMS texts only for these. | Q34. |
| A-53 | **Status wording for the team:** `ready` = "Prace zakończone", `delivered` = "Auto oddane klientowi" (owner's request, 26.10). Customers keep the package labels "Gotowe do odbioru" and "Wydane" (their app, SMS and e-mail). The visit's status card shows these forward steps as buttons leading to the quality check (R4) and the handover form (R6); a closed visit offers "Przyjmij auto ponownie". | The owner didn't find how to finish and hand over a car from the status card. | The owner wants one wording for both sides. |
| A-54 | **R3 on the visit overview:** while the car is checked in or in diagnosis, the "Raport z diagnozy" card sits under the status with "Nagraj wideo z diagnozy" (phone camera) and "Wybierz nagrane wideo"; the written reason is behind "Nie da się nagrać wideo?". Afterwards the card only says how R3 was met. Finished steps (R7 protection, R1 approval) collapse to a summary with "Zmień". | The owner saw only the reason field and no way to record. | — |
| A-55 | **Motion:** screens rise in (header, tabs, cards one after another), speed lines slide in, active underlines draw, buttons give a press response, key numbers count up on in-app navigation (not over the first paint of a full load, to avoid a flash). Everything is off with prefers-reduced-motion; the sign-in curtain is unchanged. | Package §3 / build spec §13: fast entrances, number animations; owner: "brakuje animacji". | Staff find it slow (durations are 0.3–0.5 s). |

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
| SMS | Keep Polish letters in one-to-one messages by default; campaigns drop them by default (A-38) | §6 |
| Appointment reminder | 10:00 the day before (or the last sending day before, A-40) | §8 |
| Events | Reminder to "Będę" guests the day before; waitlist promotion is automatic | §7 |
| Campaign results | Appointment requests counted within 30 days of the message | §7 |
| Visibility | VIP label hidden from customers | §9 |
| Links | Read-only item links 30 days; shared service book 14 days | §6, §8 |
| Media | Signed URLs 15 min; video ≤ 5 min and ≤ 2 GB | §4, §14 |
| Retention | Media 24 months after visit close; records anonymised 5 years after last visit | §14 |
| Theme | Dark by default; light theme tokens prepared, not yet exposed | Package §3.4 |
| Motion | Red-and-black curtain only between sign-in and the first screen; skipped with reduced motion | §13 |
| Email | Dark header with white logo, light body | §13 |
| Templates | Texts from build spec §6 and package §8.2, "Ty" form | §6 |
| Subdomain | `app.jknmotors.pl` | Package question 9 |
