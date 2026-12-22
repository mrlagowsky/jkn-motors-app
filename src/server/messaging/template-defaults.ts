/**
 * Default message templates, seeded into message_templates and editable by
 * admins. Texts come verbatim from the build spec §6 and package SPEC.md §8.2
 * [PROPOZYCJA]. Placeholders use Polish names in braces, e.g. {imię}.
 */
export type TemplateDefault = {
  key: string;
  channel: "sms" | "email" | "push";
  kind: "operational" | "marketing";
  labelPl: string;
  subject?: string;
  bodyPl: string;
};

export const TEMPLATE_DEFAULTS: TemplateDefault[] = [
  // ---- Account and sign-in (build spec §6) ----
  {
    key: "account_invite",
    channel: "email",
    kind: "operational",
    labelPl: "Zaproszenie do konta",
    subject: "Twoje konto JKN Motors jest gotowe",
    bodyPl:
      "Cześć {imię}, założyliśmy dla Ciebie konto w aplikacji JKN Motors. Znajdziesz tam historię serwisową {pojazd}, zdjęcia z naszej pracy i przypomnienia o kolejnych wizytach.\n\nAktywuj konto: {link}\n\nLink jest ważny 7 dni.",
  },
  {
    key: "account_invite",
    channel: "sms",
    kind: "operational",
    labelPl: "Zaproszenie do konta (bez e-maila)",
    bodyPl: "JKN Motors: {imię}, Twoje konto z historią serwisową {pojazd} jest gotowe. Aktywuj: {link}",
  },
  {
    key: "sign_in_code",
    channel: "sms",
    kind: "operational",
    labelPl: "Kod logowania",
    bodyPl: "{kod} to Twój kod logowania do JKN Motors. Ważny 10 minut.",
  },
  {
    key: "sign_in_code",
    channel: "email",
    kind: "operational",
    labelPl: "Link i kod logowania",
    subject: "Logowanie do JKN Motors",
    bodyPl:
      "Zaloguj się jednym kliknięciem: {link}\n\nAlbo wpisz kod: {kod}\n\nLink i kod są ważne 10 minut. Jeśli to nie Ty, zignoruj tę wiadomość.",
  },
  {
    key: "staff_invite",
    channel: "email",
    kind: "operational",
    labelPl: "Zaproszenie pracownika",
    subject: "Konto pracownika JKN Motors",
    bodyPl:
      "Cześć {imię}, masz konto pracownika w aplikacji JKN Motors. Ustaw hasło i weryfikację dwuetapową: {link}\n\nLink jest ważny 7 dni.",
  },
  // ---- Visits (package §8.2 + build spec §6) ----
  {
    key: "appointment_confirmed",
    channel: "sms",
    kind: "operational",
    labelPl: "Termin potwierdzony",
    bodyPl: "Czekamy na Ciebie {data}, godz. {godzina}, Kasztanowa 34, Dybów-Kolonia (tuż przy S8). Auto: {pojazd}. {link}",
  },
  {
    key: "appointment_reminder",
    channel: "sms",
    kind: "operational",
    labelPl: "Przypomnienie dzień przed wizytą",
    // {godzina}: "09:00", or "08:00–18:00" when the customer comes during opening hours.
    bodyPl: "Jutro, godz. {godzina}, przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji: {link}",
  },
  // Same reminder when the day before has no sending (Sunday, a holiday) and
  // it goes out earlier [PROPOZYCJA]; {dzień} = "W poniedziałek 26.10".
  {
    key: "appointment_reminder_ahead",
    channel: "sms",
    kind: "operational",
    labelPl: "Przypomnienie przed wizytą (kilka dni wcześniej)",
    bodyPl: "{dzień}, godz. {godzina}, przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji: {link}",
  },
  // Booking (phase 3): staff cancelled a booked date.
  {
    key: "appointment_cancelled",
    channel: "sms",
    kind: "operational",
    labelPl: "Wizyta odwołana przez warsztat",
    bodyPl: "JKN Motors: musimy odwołać wizytę {data} ({pojazd}).[[ {powód}.]] Przepraszamy — wybierz nowy termin w aplikacji: {link}",
  },
  // Status changes. Which statuses notify is an admin setting (default:
  // checked_in, waiting_parts, ready). Push opens the app directly, so push
  // bodies carry no link; SMS always ends with one (spec §6).
  // 1.2.0 (owner 15.12.2026): no diagnosis step by default, so no promise of a video report.
  ...statusTemplates("visit_checked_in", "Auto przyjęte", "Przyjęliśmy Twoje auto",
    "{pojazd} jest u nas. Zanim zaczniemy prace, ustalimy z Tobą ich zakres i koszt."),
  ...statusTemplates("visit_waiting_parts", "Czekamy na części", "Czekamy na części",
    "Do {pojazd} czekamy na części[[: {części}]].[[ Przewidywana dostawa: {data}.]] Damy znać, gdy ruszymy dalej."),
  // 1.2.0 (owner 15.12.2026): old parts are agreed at check-in (left in the car or disposed), not shown at pickup.
  ...statusTemplates("visit_ready", "Gotowe do odbioru", "Twoje auto jest gotowe",
    "{pojazd} czeka na Ciebie — możesz je odebrać.[[ Godziny: {godziny}.]]"),
  ...statusTemplates("visit_status_changed", "Zmiana statusu (pozostałe)", "{pojazd}: {status}",
    "Nowy status {pojazd}: {status}."),
  {
    key: "progress_update",
    channel: "push",
    kind: "operational",
    labelPl: "Nowe zdjęcia z prac",
    subject: "Nowe zdjęcia z prac",
    bodyPl: "Nowe zdjęcia z prac przy {pojazd}.",
  },
  {
    key: "progress_update",
    channel: "sms",
    kind: "operational",
    labelPl: "Nowe zdjęcia z prac (SMS)",
    bodyPl: "Nowe zdjęcia z prac przy {pojazd}. Zobacz: {link}",
  },
  {
    key: "progress_update",
    channel: "email",
    kind: "operational",
    labelPl: "Nowe zdjęcia z prac (e-mail)",
    subject: "Nowe zdjęcia z prac przy {pojazd}",
    bodyPl: "Nowe zdjęcia z prac przy {pojazd}.\n\nZobacz: {link}",
  },
  // A progress update without photos [PROPOZYCJA]: the spec's "Nowe zdjęcia"
  // text would promise photos that are not there.
  {
    key: "progress_note",
    channel: "push",
    kind: "operational",
    labelPl: "Nowe informacje z prac",
    subject: "Nowe informacje z prac",
    bodyPl: "Mamy nowe informacje z prac przy {pojazd}.",
  },
  {
    key: "progress_note",
    channel: "sms",
    kind: "operational",
    labelPl: "Nowe informacje z prac (SMS)",
    bodyPl: "JKN Motors: mamy nowe informacje z prac przy {pojazd}. Zobacz: {link}",
  },
  {
    key: "progress_note",
    channel: "email",
    kind: "operational",
    labelPl: "Nowe informacje z prac (e-mail)",
    subject: "Nowe informacje z prac przy {pojazd}",
    bodyPl: "Mamy nowe informacje z prac przy {pojazd}.\n\nZobacz: {link}",
  },
  {
    key: "visit_summary",
    channel: "email",
    kind: "operational",
    labelPl: "Podsumowanie wizyty",
    subject: "Dziękujemy za wizytę",
    // 1.2.0 (owner 15.12.2026): the link opens "Terminy", as the text says; the work done is in the car's history.
    bodyPl:
      "Dziękujemy za wizytę. Terminy kolejnych przeglądów {pojazd} znajdziesz tutaj: {link}\n\nPodsumowanie prac i zdjęcia są w aplikacji, w historii auta.",
  },
  {
    key: "visit_summary",
    channel: "sms",
    kind: "operational",
    labelPl: "Podsumowanie wizyty (SMS)",
    bodyPl: "JKN Motors: dziękujemy za wizytę. Terminy kolejnych przeglądów {pojazd}: {link}",
  },
  {
    key: "rating_request",
    channel: "push",
    kind: "operational",
    labelPl: "Prośba o ocenę",
    subject: "Jak nam poszło?",
    bodyPl: "Zajmie to 10 sekund. Twoja ocena pomaga nam być lepszymi.",
  },
  // ---- Reminders (build spec §6) ----
  {
    key: "reminder_by_date",
    channel: "sms",
    kind: "operational",
    labelPl: "Przypomnienie (termin)",
    bodyPl: "JKN Motors: {imię}, w {pojazd} zbliża się termin: {pozycje} (do {data}). Umów wizytę: {link}",
  },
  {
    key: "reminder_by_mileage",
    channel: "sms",
    kind: "operational",
    labelPl: "Przypomnienie (przebieg)",
    bodyPl: "JKN Motors: {pojazd} zbliża się do {przebieg} km, czas na: {pozycje}. Podaj przebieg lub umów wizytę: {link}",
  },
  {
    key: "reminder_inspection",
    channel: "sms",
    kind: "operational",
    labelPl: "Badanie techniczne",
    bodyPl:
      "JKN Motors: badanie techniczne {pojazd} jest ważne do {data}. Chcesz, żebyśmy wcześniej sprawdzili auto? {link}",
  },
  {
    key: "reminder_underbody_wash",
    channel: "sms",
    kind: "operational",
    labelPl: "Mycie podwozia po zimie",
    bodyPl:
      "JKN Motors: zima minęła, sól została pod autem. Zapraszamy na mycie podwozia i kontrolę zabezpieczenia ({pojazd}). Umów: {link}",
  },
  {
    key: "reminder_overdue",
    channel: "sms",
    kind: "operational",
    labelPl: "Termin minął",
    bodyPl:
      "JKN Motors: termin {pozycje} w {pojazd} minął {data}. Jeśli to już za Tobą, daj znać, zaktualizujemy historię: {link}",
  },
];

/** Push + e-mail + SMS variants of one status notification. */
function statusTemplates(key: string, labelPl: string, subject: string, body: string): TemplateDefault[] {
  return [
    { key, channel: "push", kind: "operational", labelPl, subject, bodyPl: body },
    { key, channel: "email", kind: "operational", labelPl: `${labelPl} (e-mail)`, subject, bodyPl: `${body}\n\nSzczegóły: {link}` },
    { key, channel: "sms", kind: "operational", labelPl: `${labelPl} (SMS)`, bodyPl: `JKN Motors: ${body} {link}` },
  ];
}

/**
 * One-to-one SMS templates for staff ("Wyślij SMS", spec §6) [PROPOZYCJA].
 * Placeholders: {imię}, {pojazd}, {link_do_auta}, {godziny}. The screen
 * offers every active sms template whose key starts with "custom_".
 */
TEMPLATE_DEFAULTS.push(
  {
    key: "custom_please_call",
    channel: "sms",
    kind: "operational",
    labelPl: "SMS: prośba o kontakt",
    bodyPl: "JKN Motors: {imię}, prosimy o kontakt w sprawie {pojazd}. {link_do_auta}",
  },
  {
    key: "custom_question_answered",
    channel: "sms",
    kind: "operational",
    labelPl: "SMS: odpowiedź w aplikacji",
    bodyPl: "JKN Motors: {imię}, odpowiedzieliśmy na Twoje pytanie dotyczące {pojazd}. Szczegóły: {link_do_auta}",
  },
);

/**
 * Phase 2 [PROPOZYCJA]: e-mail and push versions of the reminder texts (spec
 * §6 gives SMS only; first notice goes by SMS + e-mail, the second by push +
 * e-mail), appointment confirmations, answers, events and the waitlist.
 */
TEMPLATE_DEFAULTS.push(
  {
    key: "reminder_by_date",
    channel: "email",
    kind: "operational",
    labelPl: "Przypomnienie (termin, e-mail)",
    subject: "Zbliża się termin: {pojazd}",
    bodyPl: "Cześć {imię},\n\nw {pojazd} zbliża się termin: {pozycje} (do {data}).\n\nUmów wizytę: {link}",
  },
  {
    key: "reminder_by_date",
    channel: "push",
    kind: "operational",
    labelPl: "Przypomnienie (termin, push)",
    subject: "Zbliża się termin",
    bodyPl: "{pojazd}: {pozycje} — do {data}.",
  },
  {
    key: "reminder_by_mileage",
    channel: "email",
    kind: "operational",
    labelPl: "Przypomnienie (przebieg, e-mail)",
    subject: "{pojazd}: czas na {pozycje}",
    bodyPl: "Cześć {imię},\n\n{pojazd} zbliża się do {przebieg} km, czas na: {pozycje}.\n\nPodaj aktualny przebieg albo umów wizytę: {link}",
  },
  {
    key: "reminder_by_mileage",
    channel: "push",
    kind: "operational",
    labelPl: "Przypomnienie (przebieg, push)",
    subject: "Czas na: {pozycje}",
    bodyPl: "{pojazd} zbliża się do {przebieg} km. Podaj przebieg lub umów wizytę.",
  },
  {
    key: "reminder_inspection",
    channel: "email",
    kind: "operational",
    labelPl: "Badanie techniczne (e-mail)",
    subject: "Badanie techniczne {pojazd}",
    bodyPl: "Cześć {imię},\n\nbadanie techniczne {pojazd} jest ważne do {data}. Samo badanie odbywa się na stacji kontroli pojazdów — chcesz, żebyśmy wcześniej sprawdzili auto?\n\nUmów wizytę: {link}",
  },
  {
    key: "reminder_inspection",
    channel: "push",
    kind: "operational",
    labelPl: "Badanie techniczne (push)",
    subject: "Badanie techniczne",
    bodyPl: "{pojazd}: badanie ważne do {data}.",
  },
  {
    key: "reminder_underbody_wash",
    channel: "email",
    kind: "operational",
    labelPl: "Mycie podwozia po zimie (e-mail)",
    subject: "Mycie podwozia po zimie",
    bodyPl: "Cześć {imię},\n\nzima minęła, sól została pod autem. Zapraszamy na mycie podwozia i kontrolę zabezpieczenia ({pojazd}).\n\nUmów wizytę: {link}",
  },
  {
    key: "reminder_underbody_wash",
    channel: "push",
    kind: "operational",
    labelPl: "Mycie podwozia po zimie (push)",
    subject: "Mycie podwozia po zimie",
    bodyPl: "Sól została pod autem — zapraszamy na mycie podwozia ({pojazd}).",
  },
  {
    key: "reminder_overdue",
    channel: "email",
    kind: "operational",
    labelPl: "Termin minął (e-mail)",
    subject: "Termin minął: {pojazd}",
    bodyPl: "Cześć {imię},\n\ntermin {pozycje} w {pojazd} minął {data}. Jeśli to już za Tobą, daj znać, zaktualizujemy historię.\n\n{link}",
  },
  {
    key: "reminder_overdue",
    channel: "push",
    kind: "operational",
    labelPl: "Termin minął (push)",
    subject: "Termin minął",
    bodyPl: "{pojazd}: termin {pozycje} minął {data}.",
  },
  {
    key: "appointment_confirmed",
    channel: "email",
    kind: "operational",
    labelPl: "Termin potwierdzony (e-mail)",
    subject: "Czekamy na Ciebie {data}",
    bodyPl:
      "Czekamy na Ciebie {data}, godz. {godzina}, Kasztanowa 34, Dybów-Kolonia (tuż przy S8). Auto: {pojazd}.\n\nDodaj do kalendarza: {link}",
  },
  {
    key: "appointment_confirmed",
    channel: "push",
    kind: "operational",
    labelPl: "Termin potwierdzony (push)",
    subject: "Termin potwierdzony",
    bodyPl: "{data}, godz. {godzina} — czekamy na {pojazd}.",
  },
  {
    key: "appointment_cancelled",
    channel: "email",
    kind: "operational",
    labelPl: "Wizyta odwołana przez warsztat (e-mail)",
    subject: "Odwołana wizyta {data}",
    bodyPl: "Cześć {imię},\n\nmusimy odwołać wizytę {data} ({pojazd}).[[ {powód}.]] Przepraszamy za kłopot.\n\nWybierz nowy termin: {link}",
  },
  {
    key: "appointment_cancelled",
    channel: "push",
    kind: "operational",
    labelPl: "Wizyta odwołana przez warsztat (push)",
    subject: "Odwołana wizyta",
    bodyPl: "Wizyta {data} ({pojazd}) odwołana.[[ {powód}.]] Wybierz nowy termin.",
  },
  {
    key: "question_answered",
    channel: "email",
    kind: "operational",
    labelPl: "Odpowiedź na pytanie (e-mail)",
    subject: "Odpowiedź od JKN Motors",
    bodyPl: "Cześć {imię},\n\n{odpowiedź}\n\n{link}",
  },
  {
    key: "question_answered",
    channel: "push",
    kind: "operational",
    labelPl: "Odpowiedź na pytanie (push)",
    subject: "Odpowiedź od JKN Motors",
    bodyPl: "{odpowiedź}",
  },
  {
    key: "question_answered",
    channel: "sms",
    kind: "operational",
    labelPl: "Odpowiedź na pytanie (SMS)",
    bodyPl: "JKN Motors: {imię}, odpowiedzieliśmy na Twoje pytanie. Szczegóły: {link}",
  },
  // ---- Online quotes (phase 3; builder's drafts in the package's tone) ----
  {
    key: "quote_ready",
    channel: "sms",
    kind: "operational",
    labelPl: "Wycena do akceptacji (SMS)",
    bodyPl: "JKN Motors: wycena dla {pojazd} jest gotowa — {kwota}. Zobacz raport i zdecyduj w aplikacji: {link}",
  },
  {
    key: "quote_ready",
    channel: "email",
    kind: "operational",
    labelPl: "Wycena do akceptacji (e-mail)",
    subject: "Wycena: {pojazd}",
    bodyPl:
      "Cześć {imię},\n\nprzygotowaliśmy wycenę dla {pojazd}: {kwota} brutto, ważna do {termin}. Zobacz raport z diagnozy, pozycje i zdecyduj w aplikacji — bez dzwonienia. Bez Twojej zgody nie zaczynamy pracy.\n\nZobacz wycenę: {link}",
  },
  {
    key: "quote_ready",
    channel: "push",
    kind: "operational",
    labelPl: "Wycena do akceptacji (push)",
    subject: "Wycena gotowa",
    bodyPl: "{pojazd}: {kwota}. Zobacz raport i zdecyduj.",
  },
  {
    key: "quote_additional",
    channel: "sms",
    kind: "operational",
    labelPl: "Wycena dodatkowa (SMS)",
    bodyPl: "JKN Motors: przy {pojazd} znaleźliśmy coś jeszcze — wycena dodatkowa {kwota}. Bez Twojej zgody tego nie robimy: {link}",
  },
  {
    key: "quote_additional",
    channel: "email",
    kind: "operational",
    labelPl: "Wycena dodatkowa (e-mail)",
    subject: "Wycena dodatkowa: {pojazd}",
    bodyPl:
      "Cześć {imię},\n\nprzy pracy nad {pojazd} znaleźliśmy coś, czego nie było w wycenie: {powód}. Wycena dodatkowa: {kwota} brutto, ważna do {termin}. Bez Twojej zgody tego nie zrobimy.\n\nZobacz i zdecyduj: {link}",
  },
  {
    key: "quote_additional",
    channel: "push",
    kind: "operational",
    labelPl: "Wycena dodatkowa (push)",
    subject: "Wycena dodatkowa",
    bodyPl: "{pojazd}: {kwota}. Bez Twojej zgody tego nie robimy.",
  },
  // ---- For the office (owner 22.12.2026): a customer accepted a quote in the app ----
  {
    key: "quote_accepted_office",
    channel: "email",
    kind: "operational",
    labelPl: "Wycena zaakceptowana — dla biura (e-mail)",
    subject: "Wycena zaakceptowana: {pojazd}",
    bodyPl:
      // {kwota} stays empty for staff without costs.view (src/server/notify/staff.ts).
      "Wycena[[ {rodzaj}]] dla {pojazd}[[ (zlecenie {numer})]] została zaakceptowana w aplikacji. Klient: {klient}.[[ Kwota: {kwota}.]]\n\n{dalej}\n\nOtwórz zlecenie: {link}",
  },
  {
    key: "quote_accepted_office",
    channel: "push",
    kind: "operational",
    labelPl: "Wycena zaakceptowana — dla biura (push)",
    subject: "Wycena zaakceptowana",
    bodyPl: "{klient} — {pojazd}[[: {kwota}]]. {dalej}",
  },
  // ---- Another date than the customer asked for (owner 22.12.2026) ----
  {
    key: "appointment_proposed",
    channel: "sms",
    kind: "operational",
    labelPl: "Proponujemy inny termin (SMS)",
    bodyPl: "JKN Motors: termin, o który prosisz ({prośba}), jest już zajęty. Proponujemy {data}, godz. {godzina}. Auto: {pojazd}. Potwierdź albo wybierz inny termin: {link}",
  },
  {
    key: "appointment_proposed",
    channel: "email",
    kind: "operational",
    labelPl: "Proponujemy inny termin (e-mail)",
    subject: "Proponujemy inny termin: {data}",
    bodyPl:
      "Cześć {imię},\n\ntermin, o który prosisz ({prośba}), jest już zajęty. Proponujemy {data}, godz. {godzina}, Kasztanowa 34, Dybów-Kolonia (tuż przy S8). Auto: {pojazd}.\n\nPasuje? Potwierdź w aplikacji. Jeśli nie, wybierz inne dni — dopasujemy się: {link}",
  },
  {
    key: "appointment_proposed",
    channel: "push",
    kind: "operational",
    labelPl: "Proponujemy inny termin (push)",
    subject: "Proponujemy inny termin",
    bodyPl: "Termin {prośba} jest zajęty. Proponujemy {data}, godz. {godzina} ({pojazd}) — potwierdź albo wybierz inny.",
  },
  {
    key: "event_reminder",
    channel: "sms",
    kind: "operational",
    // No "jutro": when the day before has no sending, it goes out earlier.
    labelPl: "Wydarzenie: przypomnienie przed wydarzeniem",
    bodyPl: "JKN Motors: przypominamy — {wydarzenie}, {data_wydarzenia}. Do zobaczenia! {link}",
  },
  {
    key: "event_reminder",
    channel: "email",
    kind: "operational",
    labelPl: "Wydarzenie: przypomnienie (e-mail)",
    subject: "Przypomnienie: {wydarzenie}",
    bodyPl: "Cześć {imię},\n\nprzypominamy: {wydarzenie}, {data_wydarzenia}. Do zobaczenia!\n\nSzczegóły: {link}",
  },
  {
    key: "event_reminder",
    channel: "push",
    kind: "operational",
    labelPl: "Wydarzenie: przypomnienie (push)",
    subject: "{wydarzenie}",
    bodyPl: "{data_wydarzenia}. Do zobaczenia!",
  },
  {
    key: "event_waitlist_promoted",
    channel: "sms",
    kind: "operational",
    labelPl: "Wydarzenie: miejsce z listy rezerwowej",
    bodyPl: "JKN Motors: zwolniło się miejsce — jesteś na liście gości: {wydarzenie}, {data_wydarzenia}. {link}",
  },
  {
    key: "event_waitlist_promoted",
    channel: "email",
    kind: "operational",
    labelPl: "Wydarzenie: miejsce z listy rezerwowej (e-mail)",
    subject: "Masz miejsce: {wydarzenie}",
    bodyPl: "Cześć {imię},\n\nzwolniło się miejsce — jesteś na liście gości: {wydarzenie}, {data_wydarzenia}.\n\nSzczegóły: {link}",
  },
  {
    key: "event_waitlist_promoted",
    channel: "push",
    kind: "operational",
    labelPl: "Wydarzenie: miejsce z listy rezerwowej (push)",
    subject: "Masz miejsce",
    bodyPl: "{wydarzenie}, {data_wydarzenia}: jesteś na liście gości.",
  },
);

/**
 * Release 1.1.0 [PROPOZYCJA]: the periodic mileage question (Ustawienia →
 * Pytanie o przebieg, off by default). Not "reminder_…": it stays out of the
 * reminder cap and the catalogue's template list. {pojazd} may name several
 * cars ("Porsche 911 i Mazda MX-5"); the link opens a form for each of them.
 */
TEMPLATE_DEFAULTS.push(
  {
    key: "mileage_request",
    channel: "sms",
    kind: "operational",
    labelPl: "Pytanie o przebieg (SMS)",
    bodyPl: "JKN Motors: {imię}, jaki przebieg ma teraz {pojazd}? Wpisz go tutaj, a przypomnimy o serwisie we właściwym momencie: {link}",
  },
  {
    key: "mileage_request",
    channel: "email",
    kind: "operational",
    labelPl: "Pytanie o przebieg (e-mail)",
    subject: "Jaki przebieg ma {pojazd}?",
    bodyPl:
      "Cześć {imię},\n\nco jakiś czas pytamy o przebieg, żeby przypominać o serwisie wtedy, kiedy auto naprawdę go potrzebuje.\n\nWpisz aktualny przebieg: {link}\n\nNie chcesz takich pytań? Wyłączysz je pod tym linkiem albo w aplikacji: Konto → Powiadomienia.",
  },
  {
    key: "mileage_request",
    channel: "push",
    kind: "operational",
    labelPl: "Pytanie o przebieg (push)",
    subject: "Jaki masz przebieg?",
    bodyPl: "{pojazd}: wpisz aktualny przebieg — przypomnimy o serwisie we właściwym czasie.",
  },
);

/** A built-in text as it shipped earlier: the subject (null for SMS) and the body. */
export type LegacyText = { subject: string | null; body: string };

/** Status texts as they shipped up to 1.1.x (statusTemplates adds the per-channel frame). */
const CHECKED_IN_1_1 = "{pojazd} jest u nas. Zaczynamy od diagnozy — dostaniesz raport wideo i wycenę przed jakąkolwiek pracą.";
const READY_1_1 = "{pojazd} czeka na Ciebie. Pokażemy Ci wykonane prace i wymienione części.[[ Godziny: {godziny}.]]";

/**
 * Earlier built-in texts, by "key:channel". The seed upgrades a stored
 * template to the current default only if it still holds one of these
 * exactly — subject and body — i.e. no admin has edited it, not even the title.
 */
export const LEGACY_TEXTS: Record<string, LegacyText[]> = {
  "visit_waiting_parts:push": [
    { subject: "Czekamy na części", body: "Do {pojazd} czekamy na: {części}. Przewidywana dostawa: {data}. Damy znać, gdy ruszymy dalej." },
  ],
  "visit_ready:sms": [
    { subject: null, body: "{pojazd} czeka na Ciebie. Pokażemy Ci wykonane prace i wymienione części. Godziny: {godziny}." },
    { subject: null, body: `JKN Motors: ${READY_1_1} {link}` },
  ],
  "visit_ready:push": [{ subject: "Twoje auto jest gotowe", body: READY_1_1 }],
  "visit_ready:email": [{ subject: "Twoje auto jest gotowe", body: `${READY_1_1}\n\nSzczegóły: {link}` }],
  "visit_checked_in:sms": [{ subject: null, body: `JKN Motors: ${CHECKED_IN_1_1} {link}` }],
  "visit_checked_in:push": [{ subject: "Przyjęliśmy Twoje auto", body: CHECKED_IN_1_1 }],
  "visit_checked_in:email": [{ subject: "Przyjęliśmy Twoje auto", body: `${CHECKED_IN_1_1}\n\nSzczegóły: {link}` }],
  "visit_summary:email": [
    {
      subject: "Dziękujemy za wizytę",
      body: "Dziękujemy za wizytę. Podsumowanie prac przy {pojazd}, zdjęcia i terminy kolejnych przeglądów znajdziesz tutaj: {link}",
    },
  ],
  "visit_summary:sms": [{ subject: null, body: "JKN Motors: dziękujemy za wizytę. Podsumowanie prac przy {pojazd}: {link}" }],
  "progress_update:push": [{ subject: "Nowe zdjęcia z prac", body: "Nowe zdjęcia z prac przy {pojazd}. Zobacz: {link}" }],
  "appointment_confirmed:sms": [
    { subject: null, body: "Czekamy na Ciebie {data}, godz. {godzina}, Kasztanowa 34, Dybów-Kolonia (tuż przy S8). Auto: {pojazd}." },
  ],
  "appointment_reminder:sms": [
    { subject: null, body: "Jutro o {godzina} przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji." },
    { subject: null, body: "Jutro o {godzina} przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji: {link}" },
  ],
  "appointment_reminder_ahead:sms": [
    { subject: null, body: "{dzień} o {godzina} przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji: {link}" },
  ],
  // 1.2.0 before the security pass: the amount was not optional (left empty for staff without costs.view).
  "quote_accepted_office:email": [
    {
      subject: "Wycena zaakceptowana: {pojazd}",
      body: "Wycena[[ {rodzaj}]] dla {pojazd}[[ (zlecenie {numer})]] została zaakceptowana w aplikacji. Klient: {klient}. Kwota: {kwota}.\n\n{dalej}\n\nOtwórz zlecenie: {link}",
    },
  ],
  "quote_accepted_office:push": [{ subject: "Wycena zaakceptowana", body: "{klient} — {pojazd}: {kwota}. {dalej}" }],
};

/**
 * Messages that carry a sign-in code or an activation link. Staff never see
 * their text (it would let an employee sign in as the customer).
 */
export const SECRET_TEMPLATE_KEYS: ReadonlySet<string> = new Set(["account_invite", "sign_in_code", "staff_invite"]);

/** Placeholders a body uses, e.g. "{imię}" → "imię". */
export function placeholdersOf(body: string): string[] {
  return [...new Set([...body.matchAll(/\{([\p{L}_]+)\}/gu)].map((m) => m[1]))];
}
