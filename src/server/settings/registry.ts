import { z } from "zod";

/**
 * Admin settings (spec §9 "Ustawienia", §12 "Configuration").
 *
 * Conventions:
 * - `null` means the value is [BRAK] (unknown). The admin UI shows it as
 *   "do uzupełnienia" and the code must cope without it. Never invent it.
 * - Values listed in `proposals` are [PROPOZYCJA] defaults; they appear in
 *   docs/assumptions.md and stay editable.
 */

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
const monthDay = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "MM-DD");
const nullableText = z.string().trim().min(1).nullable();

export const settingsSchemas = {
  business: z.object({
    name: z.string().min(1),
    formerly: z.string().nullable(),
    /** Show "dawniej Kasoku Renovation" during the transition period. */
    showFormerly: z.boolean(),
    tagline: z.string(),
    address: z.object({
      street: z.string(),
      locality: z.string(),
      municipality: z.string(),
      postalCode: nullableText,
      country: z.string().length(2),
      note: z.string().nullable(),
    }),
    email: z.string().email(),
    phone: nullableText,
    website: nullableText,
    openingHours: z.object({
      reception: nullableText,
      pickup: nullableText,
      phone: nullableText,
    }),
    legal: z.object({
      legalName: nullableText,
      nip: nullableText,
      regon: nullableText,
      krsOrCeidg: nullableText,
    }),
    googleReviewUrl: nullableText,
  }),
  reminders: z.object({
    firstNoticeDays: z.number().int().min(1),
    firstNoticeKm: z.number().int().min(0),
    secondNoticeDays: z.number().int().min(0),
    overdueDays: z.number().int().min(1),
    defaultKmPerYear: z.number().int().min(1000),
    bundleWindowDays: z.number().int().min(0),
    vipCallWorkingDays: z.number().int().min(0),
    snoozeDays: z.number().int().min(1),
    dailyRunAt: time,
  }),
  quietHours: z.object({
    /** ISO weekdays allowed to send: 1 = Monday … 7 = Sunday. */
    days: z.array(z.number().int().min(1).max(7)),
    start: time,
    end: time,
    skipPublicHolidays: z.boolean(),
  }),
  caps: z.object({
    reminderMinDaysPerCustomer: z.number().int().min(0),
    marketingMinDays: z.number().int().min(0),
    marketingMaxPerMonth: z.number().int().min(0),
    campaignDailyLimit: z.number().int().min(1),
    progressBundleMinutes: z.number().int().min(0),
  }),
  sms: z.object({
    senderName: nullableText,
    /** Grosze per SMS part. */
    pricePerPartGrosze: z.number().int().min(0).nullable(),
    keepPolishLettersDefault: z.boolean(),
  }),
  pricing: z.object({
    defaultVatRate: z.number().min(0).max(100),
    /** Grosze net per hour. */
    labourRateNetGrosze: z.number().int().min(0).nullable(),
  }),
  checklists: z.object({
    intake: z.array(z.string().min(1)).min(1),
    quality: z.array(z.string().min(1)).min(1),
  }),
  notifications: z.object({
    notifyStatuses: z.array(z.string()),
  }),
  display: z.object({
    showVipLabelToCustomer: z.boolean(),
  }),
  links: z.object({
    activationDays: z.number().int().min(1),
    readOnlyLinkDays: z.number().int().min(1),
    serviceBookShareDays: z.number().int().min(1),
  }),
  auth: z.object({
    codeMinutes: z.number().int().min(1).max(60),
    codeAttempts: z.number().int().min(1).max(10),
    customerSessionDays: z.number().int().min(1).max(365),
    staffSessionDays: z.number().int().min(1).max(90),
    stepUpMinutes: z.number().int().min(1).max(60),
  }),
  media: z.object({
    signedUrlMinutes: z.number().int().min(1).max(120),
    maxVideoMinutes: z.number().int().min(1),
    maxVideoMb: z.number().int().min(1),
  }),
  retention: z.object({
    mediaMonthsAfterClose: z.number().int().min(1).nullable(),
    recordsAnonymiseYears: z.number().int().min(1).nullable(),
  }),
  legal: z.object({
    policyVersion: nullableText,
    privacyNoticePl: nullableText,
  }),
  seasons: z.object({
    antiCorrosionCheck: z.object({ start: monthDay, end: monthDay }),
    underbodyWash: z.object({ start: monthDay, end: monthDay }),
    trackSeason: z.object({ start: monthDay, end: monthDay }),
  }),
  quotes: z.object({
    validityDays: z.number().int().min(1).max(60),
  }),
  /**
   * Online booking (phase 3). Capacity is counted in half-days per bay. The
   * days the workshop takes cars and the drop-off times are [BRAK]: until
   * they are set, customers send an appointment request instead.
   */
  booking: z.object({
    days: z.array(z.number().int().min(1).max(7)),
    morningAt: time.nullable(),
    afternoonAt: time.nullable(),
    horizonDays: z.number().int().min(1).max(180),
    minNoticeHours: z.number().int().min(0),
    changeUntilHours: z.number().int().min(0),
    /** Length of a booking per service category (docs/spec/data/services.json), in half-days. */
    halfDays: z.object({
      mechanika: z.number().int().min(1),
      renowacje: z.number().int().min(1),
      modyfikacje: z.number().int().min(1),
      usa: z.number().int().min(1),
    }),
    /** Categories booked on the bodywork bay instead of a lift. */
    bodywork: z.object({
      mechanika: z.boolean(),
      renowacje: z.boolean(),
      modyfikacje: z.boolean(),
      usa: z.boolean(),
    }),
  }),
};

export type SettingsKey = keyof typeof settingsSchemas;
export type Settings<K extends SettingsKey> = z.infer<(typeof settingsSchemas)[K]>;
export type AllSettings = { [K in SettingsKey]: Settings<K> };

/** Defaults. Sources: docs/spec/data/business.json, SPEC.md, build spec §5–§14. */
export const settingsDefaults: AllSettings = {
  business: {
    name: "JKN Motors", // [FAKT]
    formerly: "Kasoku Renovation", // [FAKT]
    showFormerly: true,
    tagline: "Advanced Automotive Center", // [FAKT]
    address: {
      street: "Kasztanowa 34",
      locality: "Dybów-Kolonia",
      municipality: "gmina Radzymin",
      postalCode: null, // [BRAK]
      country: "PL",
      note: "Tuż przy trasie S8",
    },
    email: "biuro@jknmotors.pl", // [FAKT]
    phone: null, // [BRAK]
    website: null, // [BRAK — confirm jknmotors.pl]
    openingHours: { reception: null, pickup: null, phone: null }, // [BRAK]
    legal: { legalName: null, nip: null, regon: null, krsOrCeidg: null }, // [BRAK]
    googleReviewUrl: null, // [BRAK]
  },
  reminders: {
    firstNoticeDays: 30,
    firstNoticeKm: 1000,
    secondNoticeDays: 7,
    overdueDays: 14,
    defaultKmPerYear: 15000,
    bundleWindowDays: 30,
    vipCallWorkingDays: 3,
    snoozeDays: 30,
    dailyRunAt: "08:00",
  },
  quietHours: { days: [1, 2, 3, 4, 5, 6], start: "09:00", end: "19:00", skipPublicHolidays: true },
  caps: {
    reminderMinDaysPerCustomer: 7,
    marketingMinDays: 14,
    marketingMaxPerMonth: 2,
    campaignDailyLimit: 20,
    progressBundleMinutes: 30,
  },
  sms: { senderName: null, pricePerPartGrosze: null, keepPolishLettersDefault: true },
  pricing: { defaultVatRate: 23, labourRateNetGrosze: null },
  checklists: {
    intake: ["Pokrowce na fotele", "Folia na kierownicę", "Rękawiczki"], // R7 [FAKT]
    quality: [
      "Momenty dokręcenia sprawdzone (koła, zawieszenie, hamulce)",
      "Brak wycieków płynów",
      "Poziomy płynów uzupełnione",
      "Brak kontrolek błędów na desce",
      "Jazda próbna wykonana",
      "Wymienione części odłożone do pokazania klientowi",
      "Auto czyste, zabezpieczenia zdjęte",
    ],
  },
  notifications: { notifyStatuses: ["checked_in", "waiting_parts", "ready"] },
  display: { showVipLabelToCustomer: false },
  links: { activationDays: 7, readOnlyLinkDays: 30, serviceBookShareDays: 14 },
  auth: {
    codeMinutes: 10,
    codeAttempts: 5,
    customerSessionDays: 90,
    staffSessionDays: 30,
    stepUpMinutes: 10,
  },
  media: { signedUrlMinutes: 15, maxVideoMinutes: 5, maxVideoMb: 2048 },
  retention: { mediaMonthsAfterClose: 24, recordsAnonymiseYears: 5 },
  legal: { policyVersion: null, privacyNoticePl: null },
  seasons: {
    antiCorrosionCheck: { start: "09-01", end: "10-31" },
    underbodyWash: { start: "03-15", end: "04-30" },
    trackSeason: { start: "03-01", end: "03-31" },
  },
  quotes: { validityDays: 7 },
  booking: {
    days: [], // [BRAK] — opening days
    morningAt: null, // [BRAK] — drop-off times
    afternoonAt: null,
    horizonDays: 28,
    minNoticeHours: 24,
    changeUntilHours: 24,
    halfDays: { mechanika: 2, renowacje: 10, modyfikacje: 4, usa: 2 },
    bodywork: { mechanika: false, renowacje: true, modyfikacje: false, usa: false },
  },
};

/** Paths of [PROPOZYCJA] defaults, for the assumptions list. */
export const settingsProposals: string[] = [
  "reminders.*",
  "quietHours.*",
  "caps.*",
  "sms.keepPolishLettersDefault",
  "pricing.defaultVatRate",
  "checklists.quality",
  "notifications.notifyStatuses",
  "display.showVipLabelToCustomer",
  "links.*",
  "auth.customerSessionDays",
  "auth.stepUpMinutes",
  "media.*",
  "retention.*",
  "seasons.*",
  "quotes.*",
  "booking.horizonDays",
  "booking.minNoticeHours",
  "booking.changeUntilHours",
  "booking.halfDays.*",
  "booking.bodywork.*",
];
