import { z } from "zod";

/**
 * Admin settings (spec §9 "Ustawienia", §12 "Configuration").
 *
 * Conventions:
 * - `null` means the value is [BRAK] (unknown). The admin UI shows it as
 *   "do uzupełnienia" and the code must cope without it. Never invent it.
 * - Values listed in `proposals` are [PROPOZYCJA] defaults; they appear in
 *   docs/assumptions.md and stay editable.
 * - The database stores only the fields an admin has set; every other field
 *   follows these defaults, so a revised default reaches existing installs.
 * - Every field needs a row in the admin form (ustawienia/fields.ts) and a
 *   label; a unit test checks both.
 * - Renaming a field, changing its type or tightening its rule needs a data
 *   migration: a stored value that no longer validates falls back to its
 *   default (that field only) and Ustawienia shows a warning.
 */

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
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
  /**
   * Periodic "jaki masz przebieg?" question (owner feedback 26.11.2026). Off until
   * the admin switches it on; it goes out at reminders.dailyRunAt.
   */
  mileageRequests: z.object({
    enabled: z.boolean(),
    /** Ask when the last reading is older than this. */
    everyMonths: z.number().int().min(1).max(24),
    /** Messages per daily run at most (oldest readings first). */
    maxPerDay: z.number().int().min(1),
    channels: z.object({ push: z.boolean(), email: z.boolean(), sms: z.boolean() }),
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
    /** R5 (owner, 26.11.2026): when false the torque tick is optional and never blocks. */
    torqueRequired: z.boolean(),
    /** R6 (owner, 15.12.2026): when false the handover doesn't ask whether replaced parts were shown. */
    partsShownRequired: z.boolean(),
  }),
  /**
   * Steps of a zlecenie (owner feedback 15.12.2026): "Diagnoza w toku" and the
   * final "Kontrola jakości" are off for now — the customer sees Auto przyjęte →
   * Naprawa w toku → Gotowe do odbioru → Wydane. Switching them on brings back
   * the status, R3 (diagnosis video) and R4 (quality check).
   */
  workflow: z.object({
    diagnosisStep: z.boolean(),
    qualityCheckStep: z.boolean(),
  }),
  /**
   * The intake protocol (owner feedback 15.12.2026): the customer's choices at
   * check-in. Car wash: from washFromGrosze, free when the work is above
   * washFreeAboveGrosze (gross).
   */
  intakeProtocol: z.object({
    washFromGrosze: z.number().int().min(0).nullable(),
    washFreeAboveGrosze: z.number().int().min(0).nullable(),
  }),
  notifications: z.object({
    notifyStatuses: z.array(z.string()),
    /** "Gotowe do odbioru" goes by SMS too, not only when push and e-mail can't reach the customer. */
    readySms: z.boolean(),
    /** The office is told when a customer accepts a quote in the app (owner 22.12.2026): which channels. */
    officeQuoteAccepted: z.object({ push: z.boolean(), email: z.boolean() }),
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
  /**
   * Automatic deletion (applyRetention, nightly). `null` = off: nothing is
   * deleted until the owner decides the periods (open question Q17).
   * Season windows are not settings: each catalogue action has its own.
   */
  retention: z.object({
    mediaMonthsAfterClose: z.number().int().min(1).nullable(),
    recordsAnonymiseYears: z.number().int().min(1).nullable(),
  }),
  legal: z.object({
    policyVersion: nullableText,
    privacyNoticePl: nullableText,
  }),
  quotes: z.object({
    validityDays: z.number().int().min(1).max(60),
  }),
  /**
   * Online booking (phase 3). Capacity is counted in half-days per bay. The
   * days the workshop takes cars are [BRAK]: until they are set, customers
   * send an appointment request instead. Customers pick a drop-off hour, or
   * "jeszcze nie wiem — w godzinach openFrom–openTo" (owner, 02.11.2026).
   */
  booking: z.object({
    days: z.array(z.number().int().min(1).max(7)),
    openFrom: time,
    openTo: time,
    /** Morning and afternoon capacity split at this hour. */
    splitAt: time,
    horizonDays: z.number().int().min(1).max(180),
    minNoticeHours: z.number().int().min(0),
    changeUntilHours: z.number().int().min(0),
    /** At check-in, a booking for the car up to this many days back (missed) or ahead is attached. */
    checkInAttachDays: z.number().int().min(1).max(60),
    /** How long each bookable service holds a bay, in half-days (never shown to customers). */
    halfDays: z.object({
      serwis: z.number().int().min(1),
      ogledziny: z.number().int().min(1),
      wulkanizacja: z.number().int().min(1),
      klimatyzacja: z.number().int().min(1),
      powypadkowa: z.number().int().min(1),
      usa: z.number().int().min(1),
      antykorozja: z.number().int().min(1),
      tuning: z.number().int().min(1),
    }),
    /** Services done on the bodywork bay instead of a lift. */
    bodywork: z.object({
      serwis: z.boolean(),
      ogledziny: z.boolean(),
      wulkanizacja: z.boolean(),
      klimatyzacja: z.boolean(),
      powypadkowa: z.boolean(),
      usa: z.boolean(),
      antykorozja: z.boolean(),
      tuning: z.boolean(),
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
  mileageRequests: { enabled: false, everyMonths: 6, maxPerDay: 20, channels: { push: true, email: true, sms: true } },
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
    // R7 [FAKT]; owner 15.12.2026: floor mats instead of gloves.
    intake: ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"],
    quality: [
      "Momenty dokręcenia sprawdzone (koła, zawieszenie, hamulce)",
      "Brak wycieków płynów",
      "Poziomy płynów uzupełnione",
      "Brak kontrolek błędów na desce",
      "Jazda próbna wykonana",
      "Stare części zgodnie z protokołem przyjęcia",
      "Auto czyste, zabezpieczenia zdjęte",
    ],
    torqueRequired: false,
    partsShownRequired: false,
  },
  workflow: { diagnosisStep: false, qualityCheckStep: false },
  // Owner 15.12.2026: washing from 200 zł, free above 10 000 zł of work.
  intakeProtocol: { washFromGrosze: 20000, washFreeAboveGrosze: 1000000 },
  notifications: { notifyStatuses: ["checked_in", "waiting_parts", "ready"], readySms: true, officeQuoteAccepted: { push: true, email: true } },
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
  // Off until the owner decides (Q17): deleting photos and anonymising customers can't be undone.
  // Installs that saved these settings keep their stored values.
  retention: { mediaMonthsAfterClose: null, recordsAnonymiseYears: null },
  legal: { policyVersion: null, privacyNoticePl: null },
  quotes: { validityDays: 7 },
  booking: {
    days: [], // [BRAK] — the weekdays the workshop takes cars
    openFrom: "08:00", // owner, 02.11.2026: "w godzinach 8–18"
    openTo: "18:00",
    splitAt: "13:00",
    horizonDays: 28,
    minNoticeHours: 24,
    changeUntilHours: 24,
    checkInAttachDays: 14,
    halfDays: { serwis: 2, ogledziny: 1, wulkanizacja: 1, klimatyzacja: 1, powypadkowa: 2, usa: 2, antykorozja: 4, tuning: 4 },
    bodywork: { serwis: false, ogledziny: false, wulkanizacja: false, klimatyzacja: false, powypadkowa: true, usa: false, antykorozja: true, tuning: false },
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
  "checklists.torqueRequired",
  "mileageRequests.everyMonths",
  "mileageRequests.maxPerDay",
  "mileageRequests.channels.*",
  "notifications.notifyStatuses",
  "notifications.readySms",
  "notifications.officeQuoteAccepted.*",
  "workflow.*",
  "intakeProtocol.*",
  "checklists.partsShownRequired",
  "display.showVipLabelToCustomer",
  "links.*",
  "auth.customerSessionDays",
  "auth.stepUpMinutes",
  "media.*",
  "retention.*",
  "quotes.*",
  "booking.splitAt",
  "booking.horizonDays",
  "booking.minNoticeHours",
  "booking.changeUntilHours",
  "booking.checkInAttachDays",
  "booking.halfDays.*",
  "booking.bodywork.*",
];
