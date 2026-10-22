import { fillPlaceholders } from "./placeholders";
import { transliteratePolish } from "./sms";

/**
 * Campaign text rules shared by the editor (live counter, tone check) and the
 * sender (spec §7 step 3, package §3.2).
 */

/** Words the brand avoids (package §3.2: "okazja", "najtaniej", "super promocja", "promocja na wszystko"). */
const AVOIDED: { word: string; pattern: RegExp }[] = [
  { word: "okazja", pattern: /\bokazj\p{L}*/iu },
  { word: "najtaniej", pattern: /\bnajtani\p{L}*/iu },
  { word: "super promocja", pattern: /\bsuper\s+promocj\p{L}*/iu },
  { word: "promocja na wszystko", pattern: /\bpromocj\p{L}*\s+na\s+wszystko/iu },
];

/** Avoided words found in a text, for the editor's tone check. */
export function toneIssues(...texts: (string | null | undefined)[]): string[] {
  const all = texts.filter(Boolean).join("\n");
  return AVOIDED.filter((a) => a.pattern.test(all)).map((a) => a.word);
}

export const CAMPAIGN_SMS_PLACEHOLDERS = ["imię", "pojazd", "data_wydarzenia", "link"] as const;
export const PUSH_TITLE_MAX = 50;
export const PUSH_BODY_MAX = 120;

/**
 * Campaign SMS go out without Polish letters unless the author keeps them:
 * one Unicode part holds 70 characters instead of 160, which multiplies the
 * cost across a whole audience [PROPOZYCJA] (one-to-one SMS keep them, spec §6).
 */
export const CAMPAIGN_SMS_TRANSLITERATE_DEFAULT = true;

/**
 * Final SMS of a campaign: placeholders filled, the main link appended when
 * the text has no {link}, and the opt-out line that cannot be removed.
 */
export function composeCampaignSms(
  text: string,
  vars: { imię: string; pojazd: string | null; data_wydarzenia: string | null },
  links: { link: string; optOut: string },
  transliterate = CAMPAIGN_SMS_TRANSLITERATE_DEFAULT,
): string {
  const usesLink = text.includes("{link}");
  let body = fillPlaceholders(text.trim(), { ...vars, link: links.link }).trim();
  if (!usesLink) body = `${body} ${links.link}`;
  if (transliterate) body = transliteratePolish(body);
  return `${body}\nRezygnacja: ${links.optOut}`;
}

export function fillCampaignText(text: string, vars: Record<string, string | null>) {
  return fillPlaceholders(text, vars);
}
