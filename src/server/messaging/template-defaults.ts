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
    bodyPl: "Czekamy na Ciebie {data}, godz. {godzina}, Kasztanowa 34, Dybów-Kolonia (tuż przy S8). Auto: {pojazd}.",
  },
  {
    key: "appointment_reminder",
    channel: "sms",
    kind: "operational",
    labelPl: "Przypomnienie dzień przed wizytą",
    bodyPl: "Jutro o {godzina} przyjmujemy {pojazd}. Chcesz zmienić termin? Zrobisz to w aplikacji.",
  },
  // Status changes. Which statuses notify is an admin setting (default:
  // checked_in, waiting_parts, ready). Push opens the app directly, so push
  // bodies carry no link; SMS always ends with one (spec §6).
  ...statusTemplates("visit_checked_in", "Auto przyjęte", "Przyjęliśmy Twoje auto",
    "{pojazd} jest u nas. Zaczynamy od diagnozy — dostaniesz raport wideo i wycenę przed jakąkolwiek pracą."),
  ...statusTemplates("visit_waiting_parts", "Czekamy na części", "Czekamy na części",
    "Do {pojazd} czekamy na części[[: {części}]].[[ Przewidywana dostawa: {data}.]] Damy znać, gdy ruszymy dalej."),
  ...statusTemplates("visit_ready", "Gotowe do odbioru", "Twoje auto jest gotowe",
    "{pojazd} czeka na Ciebie. Pokażemy Ci wykonane prace i wymienione części.[[ Godziny: {godziny}.]]"),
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
    bodyPl:
      "Dziękujemy za wizytę. Podsumowanie prac przy {pojazd}, zdjęcia i terminy kolejnych przeglądów znajdziesz tutaj: {link}",
  },
  {
    key: "visit_summary",
    channel: "sms",
    kind: "operational",
    labelPl: "Podsumowanie wizyty (SMS)",
    bodyPl: "JKN Motors: dziękujemy za wizytę. Podsumowanie prac przy {pojazd}: {link}",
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
 * Earlier built-in texts, by "key:channel". The seed upgrades a stored
 * template to the current default only if it still holds one of these
 * (i.e. no admin has edited it).
 */
export const LEGACY_BODIES: Record<string, string[]> = {
  "visit_waiting_parts:push": [
    "Do {pojazd} czekamy na: {części}. Przewidywana dostawa: {data}. Damy znać, gdy ruszymy dalej.",
  ],
  "visit_ready:sms": [
    "{pojazd} czeka na Ciebie. Pokażemy Ci wykonane prace i wymienione części. Godziny: {godziny}.",
  ],
  "progress_update:push": ["Nowe zdjęcia z prac przy {pojazd}. Zobacz: {link}"],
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
