import { BOOKING_SERVICES } from "@/lib/booking";
import type { VisitStatus } from "@/lib/statuses";
import type { SettingsKey } from "@/server/settings/registry";

/**
 * How each settings section is edited. Labels live in messages/pl.json under
 * "settingsFields.<section>.<path with dots as underscores>" (optional
 * "<label>_hint" and a section "_lead"). A unit test checks that the fields
 * here are exactly the fields of the registry, with labels.
 */
export type FieldType =
  | "text"
  | "textarea"
  | "int"
  | "bool"
  | "time"
  | "money"
  | "percent"
  | "lines"
  | "weekdays"
  | "statuses";

export type FieldDef = {
  path: string;
  type: FieldType;
  /** May be empty: [BRAK] facts show "do uzupełnienia" until set. */
  nullable?: boolean;
  /** Empty switches a feature off; a choice, not a missing fact. */
  emptyIsOff?: boolean;
  /** Stored for later: nothing in the app reads it yet. */
  unused?: boolean;
};

export const SECTION_ORDER = [
  "business",
  "booking",
  "pricing",
  "quotes",
  "sms",
  "reminders",
  "mileageRequests",
  "quietHours",
  "caps",
  "workflow",
  "checklists",
  "intakeProtocol",
  "notifications",
  "display",
  "links",
  "auth",
  "media",
  "retention",
  "legal",
] as const satisfies readonly SettingsKey[];

export type SectionKey = (typeof SECTION_ORDER)[number];

/** Every registry section is on the screen (fails to compile otherwise). */
type _EverySectionListed = [Exclude<SettingsKey, SectionKey>] extends [never] ? true : never;
const _everySectionListed: _EverySectionListed = true;

export const isSectionKey = (v: string): v is SectionKey => (SECTION_ORDER as readonly string[]).includes(v);

export const SECTION_FIELDS: Record<SettingsKey, FieldDef[]> = {
  business: [
    { path: "name", type: "text" },
    { path: "tagline", type: "text", unused: true },
    { path: "formerly", type: "text", nullable: true },
    { path: "showFormerly", type: "bool" },
    { path: "address.street", type: "text" },
    { path: "address.postalCode", type: "text", nullable: true },
    { path: "address.locality", type: "text" },
    { path: "address.municipality", type: "text", unused: true },
    { path: "address.country", type: "text", unused: true },
    { path: "address.note", type: "text", nullable: true },
    { path: "email", type: "text" },
    { path: "phone", type: "text", nullable: true },
    { path: "website", type: "text", nullable: true, unused: true },
    { path: "openingHours.reception", type: "text", nullable: true },
    { path: "openingHours.pickup", type: "text", nullable: true },
    { path: "openingHours.phone", type: "text", nullable: true },
    { path: "legal.legalName", type: "text", nullable: true, unused: true },
    { path: "legal.nip", type: "text", nullable: true, unused: true },
    { path: "legal.regon", type: "text", nullable: true, unused: true },
    { path: "legal.krsOrCeidg", type: "text", nullable: true, unused: true },
    { path: "googleReviewUrl", type: "text", nullable: true, unused: true },
  ],
  booking: [
    { path: "days", type: "weekdays", nullable: true },
    { path: "openFrom", type: "time" },
    { path: "openTo", type: "time" },
    { path: "splitAt", type: "time" },
    { path: "horizonDays", type: "int" },
    { path: "minNoticeHours", type: "int" },
    { path: "changeUntilHours", type: "int" },
    { path: "checkInAttachDays", type: "int" },
    ...BOOKING_SERVICES.map((s) => ({ path: `halfDays.${s}`, type: "int" as const })),
    ...BOOKING_SERVICES.map((s) => ({ path: `bodywork.${s}`, type: "bool" as const })),
  ],
  pricing: [
    { path: "labourRateNetGrosze", type: "money", nullable: true },
    { path: "defaultVatRate", type: "percent" },
  ],
  quotes: [{ path: "validityDays", type: "int" }],
  sms: [
    { path: "senderName", type: "text", nullable: true },
    { path: "pricePerPartGrosze", type: "money", nullable: true },
    { path: "keepPolishLettersDefault", type: "bool" },
  ],
  reminders: [
    { path: "firstNoticeDays", type: "int" },
    { path: "firstNoticeKm", type: "int" },
    { path: "secondNoticeDays", type: "int" },
    { path: "overdueDays", type: "int" },
    { path: "defaultKmPerYear", type: "int" },
    { path: "bundleWindowDays", type: "int" },
    { path: "vipCallWorkingDays", type: "int" },
    { path: "snoozeDays", type: "int" },
    { path: "dailyRunAt", type: "time" },
  ],
  mileageRequests: [
    { path: "enabled", type: "bool" },
    { path: "everyMonths", type: "int" },
    { path: "maxPerDay", type: "int" },
    { path: "channels.push", type: "bool" },
    { path: "channels.email", type: "bool" },
    { path: "channels.sms", type: "bool" },
  ],
  quietHours: [
    { path: "days", type: "weekdays" },
    { path: "start", type: "time" },
    { path: "end", type: "time" },
    { path: "skipPublicHolidays", type: "bool" },
  ],
  caps: [
    { path: "reminderMinDaysPerCustomer", type: "int" },
    { path: "marketingMinDays", type: "int" },
    { path: "marketingMaxPerMonth", type: "int" },
    { path: "campaignDailyLimit", type: "int" },
    { path: "progressBundleMinutes", type: "int" },
  ],
  checklists: [
    { path: "intake", type: "lines" },
    { path: "quality", type: "lines" },
    { path: "torqueRequired", type: "bool" },
    { path: "partsShownRequired", type: "bool" },
  ],
  workflow: [
    { path: "diagnosisStep", type: "bool" },
    { path: "qualityCheckStep", type: "bool" },
  ],
  intakeProtocol: [
    { path: "washFromGrosze", type: "money", nullable: true },
    { path: "washFreeAboveGrosze", type: "money", nullable: true },
  ],
  notifications: [
    { path: "notifyStatuses", type: "statuses" },
    { path: "readySms", type: "bool" },
    { path: "officeQuoteAccepted.push", type: "bool" },
    { path: "officeQuoteAccepted.email", type: "bool" },
  ],
  display: [{ path: "showVipLabelToCustomer", type: "bool", unused: true }],
  links: [
    { path: "activationDays", type: "int" },
    { path: "readOnlyLinkDays", type: "int" },
    { path: "serviceBookShareDays", type: "int", unused: true },
  ],
  auth: [
    { path: "codeMinutes", type: "int" },
    { path: "codeAttempts", type: "int" },
    { path: "customerSessionDays", type: "int" },
    { path: "staffSessionDays", type: "int" },
    { path: "stepUpMinutes", type: "int" },
  ],
  media: [
    { path: "signedUrlMinutes", type: "int" },
    { path: "maxVideoMinutes", type: "int" },
    { path: "maxVideoMb", type: "int" },
  ],
  retention: [
    { path: "mediaMonthsAfterClose", type: "int", nullable: true, emptyIsOff: true },
    { path: "recordsAnonymiseYears", type: "int", nullable: true, emptyIsOff: true },
  ],
  legal: [
    { path: "policyVersion", type: "text", nullable: true },
    { path: "privacyNoticePl", type: "textarea", nullable: true },
  ],
};

/**
 * Statuses a customer can be told about when a visit reaches them (section
 * "notifications"). Not offered: requested and scheduled (bookings have their
 * own table) and quote_pending (the quote sends its own message). A unit test
 * checks every status is decided here.
 */
export const STATUS_KEYS = [
  "checked_in",
  "diagnosing",
  "in_progress",
  "waiting_parts",
  "on_hold",
  "quality_check",
  "ready",
  "delivered",
  "cancelled",
] as const satisfies readonly VisitStatus[];

export const labelKey = (path: string) => path.replace(/\./g, "_");

export function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), obj);
}

export function setPath(obj: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]] = value;
}

/** A [BRAK] field still empty ("do uzupełnienia"); an empty list counts too. Not for fields where empty means off. */
export function isMissing(def: FieldDef, value: unknown): boolean {
  if (!def.nullable || def.emptyIsOff) return false;
  return value == null || (Array.isArray(value) && value.length === 0);
}

/**
 * A złoty amount as typed in Poland: "150", "150,50", "1 200,00", "1200.5",
 * optionally with "zł". Returns grosze, or null when it isn't exactly one
 * amount: "1.200,00" or "1.200" (thousands dots are ambiguous), "12abc",
 * three decimals, a minus sign.
 */
export function parseZloty(raw: string): number | null {
  const v = raw.replace(/[\s  ]/g, "").replace(/zł$/i, "");
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(v);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

export type FieldRead = { ok: true; value: unknown } | { ok: false; code: "required" | "invalid" | "invalid_amount" };

/** One field of the settings form → its stored value. Ranges and formats are checked by the registry. */
export function readSettingsField(def: FieldDef, form: FormData): FieldRead {
  const entry = form.get(def.path);
  const raw = typeof entry === "string" ? entry.trim() : "";
  switch (def.type) {
    case "text":
    case "textarea":
    case "time":
      return { ok: true, value: raw === "" && def.nullable ? null : raw };
    case "int":
    case "percent": {
      if (raw === "") return def.nullable ? { ok: true, value: null } : { ok: false, code: "required" };
      const n = Number(raw.replace(/[\s  ]/g, "").replace(",", "."));
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, code: "invalid" };
    }
    case "money": {
      if (raw === "") return def.nullable ? { ok: true, value: null } : { ok: false, code: "required" };
      const grosze = parseZloty(raw);
      return grosze == null ? { ok: false, code: "invalid_amount" } : { ok: true, value: grosze };
    }
    case "bool":
      return { ok: true, value: entry === "on" || entry === "true" || entry === "1" };
    case "lines":
      return { ok: true, value: raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) };
    case "weekdays": {
      const days = new Set(form.getAll(def.path).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7));
      return { ok: true, value: [...days].sort((a, b) => a - b) };
    }
    case "statuses": {
      const chosen = new Set(form.getAll(def.path));
      return { ok: true, value: STATUS_KEYS.filter((s) => chosen.has(s)) };
    }
  }
}
