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
| Q6 | Is `app.jknmotors.pl` the app's address? Hosting provider and region | `APP_URL`, deployment | open |
| Q7 | Who creates the first admin account (owner's e-mail) and team e-mails/phones | `npm run admin:create`, Zespół | open |

## Product decisions

| # | Question | Default used until answered |
|---|---|---|
| Q8 | Bartek: employee with all capabilities, or a second admin? | Employee with all capabilities |
| Q9 | Should assistants and the video operator see costs? | No (preset "Bez kosztów") |
| Q10 | VIP: who may mark VIP; show the VIP label to customers; are "personal call before automatic reminder, early event access, VIP-only offers" the right benefits? | `customers.vip` capability; label hidden |
| Q11 | Confirm or correct the default service intervals (Bartek, Krzysztof) | Build spec §5 table, see `docs/assumptions.md` |
| Q12 | New labour rate (150 zł net today; 200 or 250 considered); show private customers gross only, or net and gross; any customers without VAT? | Rate empty; VAT 23 %; private customers will see gross |
| Q13 | How quotes are calculated (hours × rate + parts, flat fee, ranges) | Hours × rate + parts (phase 1 items) |
| Q14 | Payments: cash/card/transfer, deposits, online payments | Out of scope for this build |
| Q15 | Accounting / invoicing system to integrate or export to | Out of scope (later) |
| Q16 | Rescheduling / cancellation rules for appointments | Requests with up to 3 preferred days; staff confirm and can move the date (A-39) |
| Q17 | Retention of photos, videos and service records; warranty rules for repairs | Media 24 months; records anonymised after 5 years |
| Q18 | Existing customers from the Kasoku Renovation era: is there a list to import, in what format? | CSV import is release 2 |
| Q19 | Who works the call list and answers customer questions until the service advisor is hired? | Anyone on the team; rows can be assigned ("Moje"); VIP rows go to the VIP's contact person |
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
| Q45 | Public address of the app (domain, e.g. app.jknmotors.pl) and how it is published (Cloudflare Tunnel recommended, docs/INSTALL.md §7) | Needed for the install: APP_URL |
| Q46 | Which mailbox sends e-mails (SMTP) and which SMS provider/account (SMSAPI.pl implemented) | E-mail via the workshop mailbox; SMS when the owner opens an account |
