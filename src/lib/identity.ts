import { parsePhoneNumberFromString } from "libphonenumber-js/min";

/** Client-safe identity helpers: phones (E.164), emails, NIP, sign-in identifiers. */

/** Normalise a phone typed in any format to E.164; Polish numbers by default (+48). */
export function toE164(input: string): string | null {
  const cleaned = input.trim();
  if (!cleaned) return null;
  const parsed = parsePhoneNumberFromString(cleaned, "PL");
  return parsed && parsed.isValid() ? parsed.number : null;
}

/** "+48600100200" → "+48 600 100 200" for display. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const parsed = parsePhoneNumberFromString(e164);
  return parsed ? parsed.formatInternational() : e164;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(input: string): string | null {
  const v = input.trim().toLowerCase();
  return v.length <= 254 && EMAIL_RE.test(v) ? v : null;
}

export type SignInIdentifier = { type: "email"; value: string } | { type: "phone"; value: string };

/** One field, "e-mail lub telefon" (spec §8 sign-in). */
export function parseIdentifier(input: string): SignInIdentifier | null {
  if (input.includes("@")) {
    const email = normalizeEmail(input);
    return email ? { type: "email", value: email } : null;
  }
  const phone = toE164(input);
  return phone ? { type: "phone", value: phone } : null;
}

/** Polish NIP: 10 digits, weighted checksum mod 11. Dashes and spaces ignored. */
export function isValidNip(input: string): boolean {
  const digits = input.replace(/[\s-]/g, "").replace(/^PL/i, "");
  if (!/^\d{10}$/.test(digits)) return false;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = w.reduce((acc, weight, i) => acc + weight * Number(digits[i]), 0);
  const check = sum % 11;
  return check !== 10 && check === Number(digits[9]);
}

export function normalizeNip(input: string): string {
  return input.replace(/[\s-]/g, "").replace(/^PL/i, "");
}
