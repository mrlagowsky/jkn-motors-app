import { fillPlaceholders } from "./placeholders";

/**
 * Example values for template previews in admin (spec §9 "preview and
 * placeholder checks"), shaped like the real ones so the SMS part count is
 * right. Every placeholder a built-in template uses has one (unit test).
 */
export const SAMPLE_VARS: Record<string, string> = {
  imię: "Anna",
  pojazd: "Porsche 911",
  link: "https://jkn.example/s/AbCdEfGhIjKlMnOpQrStUv",
  link_do_auta: "https://jkn.example/s/AbCdEfGhIjKlMnOpQrStUv",
  kod: "482913",
  data: "24.10.2026",
  godzina: "10:00",
  godziny: "pn–pt 8:00–17:00",
  części: "klocki hamulcowe",
  status: "Naprawa w toku",
  pozycje: "wymiana oleju",
  przebieg: "60 000",
  /** Booking reminders (dayPhrase). */
  dzień: "W poniedziałek 26.10",
  /** Cancelled booking; extra work found during a repair. */
  powód: "luz na wahaczu",
  odpowiedź: "Tak, zrobimy to przy tej samej wizycie — wycenę dostaniesz w aplikacji.",
  /** Quotes: formatMoney of the gross total, valid until. */
  kwota: "1 234,56 zł",
  termin: "31.10.2026",
  /** Events: title and eventDateLabel. */
  wydarzenie: "Dzień otwarty JKN Motors",
  data_wydarzenia: "sobota, 14.11.2026, 10:00",
  /** Another date than asked for: the customer's days. */
  prośba: "23.12",
  /** For the office: who accepted, the order number, which quote, what next. */
  klient: "Anna Kowalska",
  numer: "15/2026",
  rodzaj: "dodatkowa",
  dalej: "Auto czeka na zaplanowanie naprawy.",
};

/**
 * Without these the message cannot do its job (sign in, open the screen).
 * One-to-one SMS templates ("custom_*") get the car link appended anyway.
 */
const ESSENTIAL = ["link", "kod"];

const PLACEHOLDER = /\{([\p{L}_]+)\}/gu;

export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

export type TemplateCheck = {
  /** Placeholders this template cannot fill. */
  unknown: string[];
  /** Essential placeholders the default uses but the new text drops. */
  missingRequired: string[];
  /** Other placeholders the default uses but the new text drops (allowed, flagged). */
  missingOptional: string[];
  /** "[[" without "]]" or the other way round. */
  unbalanced: boolean;
  ok: boolean;
};

/**
 * Check an edited template against the placeholders its event provides.
 * Push messages open the app directly, so they never need a link.
 */
export function checkTemplate(input: {
  channel: string;
  allowed: string[];
  /** One-to-one SMS: placeholders are a menu, none is expected. */
  oneToOne?: boolean;
  subject: string | null;
  body: string;
}): TemplateCheck {
  const used = placeholdersIn(`${input.subject ?? ""} ${input.body}`);
  const unknown = used.filter((p) => !input.allowed.includes(p));
  const expected = input.oneToOne ? [] : input.allowed.filter((p) => !(input.channel === "push" && (p === "link" || p === "link_do_auta")));
  const missing = expected.filter((p) => !used.includes(p));
  const missingRequired = missing.filter((p) => ESSENTIAL.includes(p));
  const missingOptional = missing.filter((p) => !ESSENTIAL.includes(p));
  const opens = (input.body.match(/\[\[/g) ?? []).length;
  const closes = (input.body.match(/\]\]/g) ?? []).length;
  const unbalanced = opens !== closes;
  return { unknown, missingRequired, missingOptional, unbalanced, ok: unknown.length === 0 && missingRequired.length === 0 && !unbalanced };
}

export function previewTemplate(subject: string | null, body: string) {
  return { subject: subject ? fillPlaceholders(subject, SAMPLE_VARS) : null, body: fillPlaceholders(body, SAMPLE_VARS) };
}
