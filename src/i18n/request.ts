import { getRequestConfig } from "next-intl/server";

/**
 * Polish only for now (spec §11, §13); every string lives in messages/*.json
 * so English can be added later without touching components.
 */
export const LOCALE = "pl";
export const TIME_ZONE = "Europe/Warsaw";

export default getRequestConfig(async () => ({
  locale: LOCALE,
  timeZone: TIME_ZONE,
  messages: (await import(`../../messages/${LOCALE}.json`)).default,
  formats: {
    dateTime: {
      short: { day: "2-digit", month: "2-digit", year: "numeric" },
      dateTime: { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" },
      time: { hour: "2-digit", minute: "2-digit" },
    },
    number: {
      pln: { style: "currency", currency: "PLN" },
      km: { maximumFractionDigits: 0 },
    },
  },
}));
