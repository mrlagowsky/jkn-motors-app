/**
 * SMS length rules (build spec §6). Shared by the server and the live counter
 * in the browser.
 *
 * GSM-7: 160 characters in one part, 153 per part when split. Characters from
 * the extension table (e.g. € [ ] { }) take two slots.
 * Anything outside GSM-7 (Polish letters, emoji) switches the whole message to
 * UCS-2: 70 per part, 67 per part when split. Counted in UTF-16 code units.
 */
import { fillPlaceholders } from "./placeholders";

const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXTENDED = "^{}\\[~]|€\f";

const basic = new Set(GSM7_BASIC);
const extended = new Set(GSM7_EXTENDED);

export type SmsEncoding = "gsm7" | "ucs2";

export type SmsInfo = {
  encoding: SmsEncoding;
  /** Characters as the network counts them (GSM-7 septets or UCS-2 code units). */
  units: number;
  parts: number;
  /** Units left in the current part. */
  remaining: number;
};

export function smsInfo(text: string): SmsInfo {
  let gsm = true;
  let septets = 0;
  for (const ch of text) {
    if (basic.has(ch)) septets += 1;
    else if (extended.has(ch)) septets += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return partsFor("gsm7", septets, 160, 153);
  return partsFor("ucs2", text.length, 70, 67);
}

function partsFor(encoding: SmsEncoding, units: number, single: number, multi: number): SmsInfo {
  if (units === 0) return { encoding, units, parts: 0, remaining: single };
  if (units <= single) return { encoding, units, parts: 1, remaining: single - units };
  const parts = Math.ceil(units / multi);
  return { encoding, units, parts, remaining: parts * multi - units };
}

const POLISH_MAP: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
  Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z",
};

/** "Bez polskich znaków": transliterate Polish letters (and smart quotes) to GSM-7. */
export function transliteratePolish(text: string): string {
  return text
    .replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, (c) => POLISH_MAP[c] ?? c)
    .replace(/[„”“]/g, '"')
    .replace(/[‚‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...");
}

/** Estimated cost in grosze, or null when the price per part is unknown ([BRAK]). */
export function smsCost(info: SmsInfo, pricePerPartGrosze: number | null): number | null {
  return pricePerPartGrosze == null ? null : info.parts * pricePerPartGrosze;
}

/** Placeholders an employee can use in a one-to-one SMS (spec §6). */
export const ONE_TO_ONE_PLACEHOLDERS = ["imię", "pojazd", "link_do_auta", "godziny"] as const;

/** Longest one-to-one SMS we send [PROPOZYCJA]. */
export const ONE_TO_ONE_MAX_PARTS = 6;

/**
 * The final text of a one-to-one SMS: placeholders filled, and the car link
 * appended when the text does not use {link_do_auta} — a named sender cannot
 * receive replies, so every SMS ends with a way back to us (spec §6).
 */
export function composeOneToOneSms(
  text: string,
  vars: { imię: string; pojazd: string | null; godziny: string | null },
  opts: { link: string; transliterate: boolean },
): string {
  const usesLink = text.includes("{link_do_auta}");
  let body = fillPlaceholders(text.trim(), { ...vars, link_do_auta: opts.link }).trim();
  if (!usesLink) body = `${body} ${opts.link}`;
  return opts.transliterate ? transliteratePolish(body) : body;
}
