/**
 * How each settings section is edited. Labels live in messages/pl.json under
 * "settingsFields.<section>.<path with dots as underscores>".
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
  | "statuses"
  | "monthDay";

export type FieldDef = { path: string; type: FieldType; nullable?: boolean };

export const SECTION_ORDER = [
  "business",
  "booking",
  "pricing",
  "quotes",
  "sms",
  "reminders",
  "quietHours",
  "caps",
  "checklists",
  "notifications",
  "display",
  "links",
  "auth",
  "media",
  "retention",
  "legal",
  "seasons",
] as const;

export type SectionKey = (typeof SECTION_ORDER)[number];

export const SECTION_FIELDS: Record<SectionKey, FieldDef[]> = {
  business: [
    { path: "name", type: "text" },
    { path: "tagline", type: "text" },
    { path: "formerly", type: "text", nullable: true },
    { path: "showFormerly", type: "bool" },
    { path: "address.street", type: "text" },
    { path: "address.postalCode", type: "text", nullable: true },
    { path: "address.locality", type: "text" },
    { path: "address.municipality", type: "text" },
    { path: "address.country", type: "text" },
    { path: "address.note", type: "text", nullable: true },
    { path: "email", type: "text" },
    { path: "phone", type: "text", nullable: true },
    { path: "website", type: "text", nullable: true },
    { path: "openingHours.reception", type: "text", nullable: true },
    { path: "openingHours.pickup", type: "text", nullable: true },
    { path: "openingHours.phone", type: "text", nullable: true },
    { path: "legal.legalName", type: "text", nullable: true },
    { path: "legal.nip", type: "text", nullable: true },
    { path: "legal.regon", type: "text", nullable: true },
    { path: "legal.krsOrCeidg", type: "text", nullable: true },
    { path: "googleReviewUrl", type: "text", nullable: true },
  ],
  booking: [
    { path: "days", type: "weekdays", nullable: true },
    { path: "morningAt", type: "time", nullable: true },
    { path: "afternoonAt", type: "time", nullable: true },
    { path: "horizonDays", type: "int" },
    { path: "minNoticeHours", type: "int" },
    { path: "changeUntilHours", type: "int" },
    { path: "halfDays.mechanika", type: "int" },
    { path: "halfDays.renowacje", type: "int" },
    { path: "halfDays.modyfikacje", type: "int" },
    { path: "halfDays.usa", type: "int" },
    { path: "bodywork.mechanika", type: "bool" },
    { path: "bodywork.renowacje", type: "bool" },
    { path: "bodywork.modyfikacje", type: "bool" },
    { path: "bodywork.usa", type: "bool" },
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
  ],
  notifications: [{ path: "notifyStatuses", type: "statuses" }],
  display: [{ path: "showVipLabelToCustomer", type: "bool" }],
  links: [
    { path: "activationDays", type: "int" },
    { path: "readOnlyLinkDays", type: "int" },
    { path: "serviceBookShareDays", type: "int" },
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
    { path: "mediaMonthsAfterClose", type: "int", nullable: true },
    { path: "recordsAnonymiseYears", type: "int", nullable: true },
  ],
  legal: [
    { path: "policyVersion", type: "text", nullable: true },
    { path: "privacyNoticePl", type: "textarea", nullable: true },
  ],
  seasons: [
    { path: "antiCorrosionCheck.start", type: "monthDay" },
    { path: "antiCorrosionCheck.end", type: "monthDay" },
    { path: "underbodyWash.start", type: "monthDay" },
    { path: "underbodyWash.end", type: "monthDay" },
    { path: "trackSeason.start", type: "monthDay" },
    { path: "trackSeason.end", type: "monthDay" },
  ],
};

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
] as const;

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
