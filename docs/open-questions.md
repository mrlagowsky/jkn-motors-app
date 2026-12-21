# Open questions for the owner

Every `[BRAK]` the build has hit, plus the questions from build spec §16 and package SPEC.md §16. Nothing here is invented in the app: unknown values are empty settings shown as **"do uzupełnienia"** in Administracja → Ustawienia, or environment variables.

## Blocking launch (not development)

| # | Question | Where it lands | Status |
|---|---|---|---|
| Q1 | Contact phone and opening hours (separately: reception, pick-ups, phone contact) | Ustawienia → Dane firmy | open |
| Q2 | Legal name, NIP, REGON, KRS/CEIDG, postal code, invoice address | Ustawienia → Dane firmy (email footers) | open |
| Q3 | Privacy policy, terms, information notice (klauzula informacyjna) — who writes them; does the lawyer agree that **service reminders need consent**? | Ustawienia → Teksty prawne; consents store the policy version | open |
| Q4 | SMS provider (EU, with DPA), registered sender name "JKN Motors", monthly budget, price per part | Ustawienia → SMS; provider adapter in `src/server/messaging/providers.ts` | open |
| Q5 | E-mail provider (EU data residency) and access to jknmotors.pl DNS for SPF/DKIM/DMARC; separate subdomain for marketing? | provider adapter, DNS | open |
| Q6 | Is `app.jknmotors.pl` the app's address? Hosting provider and region | `APP_URL`, deployment | **answered (19.11.2026):** the address is `https://jknmotorsapp.com` (Q45); the app runs on the workshop's own Windows 11 PC (docs/INSTALL.md), published through Cloudflare Tunnel |
| Q7 | Who creates the first admin account (owner's e-mail) and team e-mails/phones | `npm run admin:create`, Zespół | open |

## Product decisions

| # | Question | Default used until answered |
|---|---|---|
| Q8 | Bartek: employee with all capabilities, or a second admin? | Employee with all capabilities |
| Q9 | Should assistants and the video operator see costs? | No (preset "Asystent / wideo" in Zespół, since 1.1.0) |
| Q10 | VIP: who may mark VIP; show the VIP label to customers; are "personal call before automatic reminder, early event access, VIP-only offers" the right benefits? | `customers.vip` capability; label hidden |
| Q11 | Confirm or correct the default service intervals (Bartek, Krzysztof) | Build spec §5 table, see `docs/assumptions.md` |
| Q12 | New labour rate (150 zł net today; 200 or 250 considered); show private customers gross only, or net and gross; any customers without VAT? | Rate empty; VAT 23 %; private customers will see gross |
| Q13 | How quotes are calculated (hours × rate + parts, flat fee, ranges) | Hours × rate + parts (phase 1 items) |
| Q14 | Payments: cash/card/transfer, deposits, online payments | Out of scope for this build |
| Q15 | Accounting / invoicing system to integrate or export to | Out of scope (later) |
| Q16 | Rescheduling / cancellation rules for appointments | Requests with up to 3 preferred days; staff confirm and can move the date (A-39) |
| Q17 | Retention of photos, videos and service records; warranty rules for repairs | Media 24 months; records anonymised after 5 years |
| Q18 | Existing customers from the Kasoku Renovation era: is there a list to import, in what format? | CSV import is release 2 |
| Q19 | Who works the call list and answers customer questions until the service advisor is hired? | Since 1.1.0 only staff with the office view ("Biuro", capability `customers.view`) and admins see Do kontaktu; rows can be assigned ("Moje"); VIP rows go to the VIP's contact person (A-74) |
| Q20 | Are open days / Cars & Coffee / track days planned for 2027 (events in first release)? | Events are built (phase 2) |
| Q21 | Diagnosis video (R3): mandatory with a written exception, or optional? | Mandatory with a written reason if missing |
| Q22 | Besides `checked_in`, `waiting_parts`, `ready`, which status changes should message the customer? | Those three |
| Q23 | Google Business profile link for review requests; current Instagram/Facebook handles | Empty setting |
| Q24 | Marketing use of customer car photos: wording of the consent statement | Toggle text in `messages/pl.json` → `consents.media_use` |
| Q25 | Who records the diagnosis videos and on what equipment; realistic visits per day | Affects phase 1 upload limits |
| Q26 | Courtesy cars / pick-up and delivery — offered, and on what terms? | Out of scope (later) |
| Q27 | Opening hours text for SMS `{godziny}` placeholder | Empty until Q1 is answered |
| Q28 | Confirm the "Auta z USA — przygotowanie do rejestracji" service description | As on the website |
| Q29 | Review the drafted "Dlaczego to ważne" lines and the quality checklist (assumption A-08) | Builder's drafts |
| Q30 | R2: when the agreed work is entered item by item during the repair, may the employee mark an item "W ramach zatwierdzonego zakresu" instead of recording a new approval? Should someone else confirm it? | Yes, by the employee alone, on record (A-15) |
| Q31 | Video processing on the server: is FFmpeg available on the chosen host (transcoding to MP4 + HLS, posters)? | Installed on the dev machine; on the host unknown — videos kept as uploaded without it (A-18) |
| Q32 | Workshop phone for the end of SMS messages (spec §6: "a short link or the workshop phone") | Short link only, phone is Q1 |
| Q33 | Texts for one-to-one SMS templates and the "new information" progress message (`custom_*`, `progress_note`) | Builder's drafts, editable in Szablony (A-23, A-24) |
| Q34 | Texts for reminder e-mails and push, event reminders and waitlist, answers to questions, appointment confirmations by e-mail, and the reminder sent days ahead when the day before is a Sunday or holiday | Builder's drafts in the package's tone, editable in Szablony (A-40, A-52) |
| Q35 | Campaign SMS: drop Polish letters by default to keep one part per message (cost), or keep them? | Dropped by default, switchable per campaign (A-38) |
| Q36 | Customers without reminder consent: should they appear on the call list already at the first notice (T−30 days), or only once the item is due? | From the first notice (A-34) |
| Q37 | Opening hours for "Odezwiemy się w godzinach pracy" | Q1. Cars are taken 8:00–18:00 (owner, 02.11.2026); for planning the bays the day is split at 13:00 (A-60) |
| Q38 | **Online booking:** on which weekdays does the workshop take cars? (Hours: 8:00–18:00, answered 02.11.2026.) | Empty — online booking stays off and customers send requests until set in Ustawienia → Rezerwacje online (A-60). The demo uses Mon–Fri. |
| Q39 | How long does each service hold a bay (serwis, oględziny, wulkanizacja, klimatyzacja, naprawa powypadkowa, konwersja z USA, antykorozja, tuning), and which of them go to the bodywork bay? | 1 day / ½ / ½ / ½ / 1 day on the bodywork bay / 1 day / 2 days on the bodywork bay / 2 days (A-68) |
| Q40 | Booking rules: minimum notice, how far ahead, and until when customers may change or cancel themselves | 24 h / 28 days / 24 h (A-60) |
| Q41 | Should cars already in the workshop without a booking (walk-ins, cars waiting for parts) reduce the online capacity? If yes, which statuses occupy a lift? | No — only bookings take bays (A-61) |
| Q42 | Quotes: how long a quote stays valid, and the texts of the quote messages (SMS, e-mail, push) | 7 days; builder's drafts, editable in Szablony (A-56) |
| Q43 | Text of the message when the workshop cancels a booked visit | Builder's draft `appointment_cancelled`, editable in Szablony (A-63) |
| Q44 | R4: who in the team counts as an experienced person for the final quality check? | Every employee who could close visits got "Kontrola jakości"; the admin unticks it for assistants in Zespół (A-69) |
| Q45 | Public address of the app (domain, e.g. app.jknmotors.pl) and how it is published (Cloudflare Tunnel recommended, docs/INSTALL.md §7) | **Answered (19.11.2026):** `jknmotorsapp.com`, registered at Cloudflare (DNS there). `APP_URL=https://jknmotorsapp.com`; the Cloudflare Tunnel public hostname points to **`http://127.0.0.1:3000`**, not `localhost` (cloudflared on Windows resolved `localhost` to `::1`, where the server doesn't listen, and every visitor got 502). INSTALL.md still uses `app.jknmotors.pl` as its example address. |
| Q46 | Which mailbox sends e-mails (SMTP) and which SMS provider/account (SMSAPI.pl implemented) | E-mail via the workshop mailbox; SMS when the owner opens an account |

## Server and operations (install guide, 19.11.2026)

These numbers are cited in [docs/INSTALL.md](INSTALL.md). Q51, Q53 and Q55 are not used (no document cites them).

| # | Question | Default used until answered |
|---|---|---|
| Q47 | Text of the maintenance page ("Trwa aktualizacja / We're updating": "Wrócimy za kilka minut — Twoje dane są bezpieczne", Polish first, then English): is the wording right? (INSTALL.md §8) | Builder's text in `public/maintenance.html`; changing it is a code change (EXTENDING.md) |
| Q48 | Should the maintenance page also say how to reach the workshop (phone, opening hours — Q1)? (INSTALL.md §8) | No contact details on the page |
| Q49 | Set up the optional Cloudflare Worker that shows the maintenance page while the whole computer is off or rebooting? It takes about 5 minutes in the owner's Cloudflare dashboard (`deploy/cloudflare/README.md`). | Not set up: Cloudflare's own error page while the PC is off; phones that opened the app before show the page from the service worker |
| Q50 | Where does the second backup copy ("Kopia dodatkowa") go — a second disk, a USB disk or a NAS — and who copies backups off the computer regularly (fire, theft, a dead disk)? | Empty (off); Panel techniczny shows the state. INSTALL.md §10 recommends a second copy |
| Q52 | When the second backup copy fails, should the staff home banner warn the admin too? | No: only Panel techniczny shows a yellow warning (the backup itself still counts as good) |
| Q54 | Downloading backups from Panel techniczny → Kopie zapasowe ("Pobierz"): keep it, or switch it off? A backup holds every customer's personal data. | Admins only, with a fresh 2FA code, recorded in Dziennik zmian (`backup_downloaded`) |
| Q56 | Windows Update active hours on the server: when may the PC restart for updates? | INSTALL.md suggests 6:00–23:00 as active hours, so restarts happen at night |
| Q57 | **Release branch:** keep the server on `feature-builder` (every update follows that branch) or move `main` to each release and switch the server to `main` once (`git checkout -B main origin/main`, INSTALL.md §12)? Also: the repository is private, so `git clone` and every update ask for a GitHub sign-in on the server — whose account? | `feature-builder` (the server was installed from it; `main` holds only "Initial commit"). Recommended: `main`, so only released versions reach the workshop |

## Release 1.1.0 (owner feedback 26.11.2026)

| # | Question | Default used until answered |
|---|---|---|
| Q58 | **Before the 1.1.0 update:** were 2026 paper cards already given order numbers? If yes, from which number should 2026 continue? | **answered (26.11.2026): no** — paper cards had no order numbers; 2026 starts at 1/2026, `0011` runs unchanged (A-73) |
| Q59 | Should `/zlecenia/…` addresses be added next to `/wizyty/…`? | No: addresses stay `/wizyty/…` (A-72) |
| Q60 | May mechanics in the workshop view add a customer or a car that isn't in the system yet? | No: the screen says "Nie ma auta w systemie? Poproś biuro o dodanie klienta i auta." (A-75) |
| Q61 | May a mechanic in the workshop view restore an archived car at check-in? | No: "Poproś biuro o przywrócenie auta z archiwum." |
| Q62 | Bookings missed before 1.1.0 (the car came in, the booking stayed "scheduled"): link them in bulk, or leave them for staff to link with "Połącz ze zleceniem" in the Terminarz? | Staff link them (recommended) |
| Q63 | Should the extra prefetch load of the new loading screens on long lists (Szukaj results, W warsztacie, Zadania) be measured on the server, and switched off for those lists if it is heavy? | Not measured; prefetch on |
| Q64 | When a car is detached or moved to another owner, should the old owner's open appointment requests for it be closed automatically? | No: confirming them is refused (`vehicle_no_owner` / `invalid_state`) and staff close them by hand |
| Q65 | When a car changes owner, should a manual reminder's staff note be cleared? | Yes, it is cleared with the rest of the old owner's state (A-85) |
| Q66 | Approve the texts of the mileage question (Szablony: "Pytanie o przebieg" SMS, e-mail, push) and decide when to switch it on (Ustawienia → Pytanie o przebieg). Set the SMS sender name first (Q4). | Builder's drafts; the question is off (A-87) |
| Q67 | Should the mileage question also go to customers without the service-reminder consent? | No |
| Q68 | Should a deliberately free job be shown to the customer as "Gratis"? It would need a new "price entered" field per pozycja. | No amount is shown for 0 zł, also for free work (A-83) |
| Q69 | Adding forgotten pozycje to a handed-over zlecenie: skip the R2 approval choice altogether? | One choice per save, "W ramach zatwierdzonego zakresu" preselected (A-79) |
| Q70 | Is "Zmień datę wpisu" (correcting a historic entry's date after saving) needed now? | Not built: a wrongly typed entry date can only be fixed by deleting and re-entering the entry |
| Q71 | **Owner dashboard and revenue shares** (requested 19.11.2026, not built): share = % of labour net and a separate % of parts net per employee with valid-from dates? lines split by % between employees? month = handover month? only approved pozycje of handed-over zlecenia, historic entries excluded? A share of the parts *margin* would need a purchase cost per line. | Nothing built; the proposed defaults are in HANDOFF.md |
| Q72 | **Intake protocol — is a verbal agreement enough?** The app records the customer's choices and can print them for a signature. Should the signed paper be required, or scanned into the app? Only a lawyer can say whether a verbal agreement is enough. | Recorded in the app; printing and signing are optional (A-100) |
| Q73 | "Gotowe do odbioru" by SMS costs one SMS per car (two with Polish letters). Keep it on? | On (`notifications.readySms`, A-99) |
| Q74 | Should "koszt szacunkowy" be marked separately for labour and for parts? Should a price range have a limit (e.g. "do" at most 2× "od")? | One flag per pozycja; no limit (A-102) |
| Q75 | Wash: is it "od 200 zł brutto", and does the 10 000 zł threshold mean the gross total of the zlecenie? | Shown as a hint only, from settings (A-100) |
| Q76 | Who in the office should hear about an accepted quote — everyone with office access, or one person? By e-mail, push, or both? | Every admin and office employee, e-mail and push (A-108) |
| Q77 | When the workshop proposes another date, must the customer confirm it, or is it booked unless they answer? Should the office get a call reminder when there's no answer? | Booked; the customer can confirm or ask for another; no reminder (A-111) |
