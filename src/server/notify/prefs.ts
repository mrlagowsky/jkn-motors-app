import type { NotificationPrefs } from "../db/schema";

export type MessageType = keyof NotificationPrefs;
export type Channel = "sms" | "email" | "push";

/**
 * Konto → Powiadomienia (spec §6): the customer picks channels for Postęp prac,
 * Przypomnienia, Oferty i wydarzenia and Pytania o przebieg. Anything not
 * switched off is allowed; consents still decide whether reminders, mileage
 * questions and marketing may be sent at all.
 */
export function channelAllowed(prefs: NotificationPrefs | null | undefined, type: MessageType, channel: Channel): boolean {
  return prefs?.[type]?.[channel] !== false;
}

export const MESSAGE_TYPES: MessageType[] = ["progress", "reminders", "marketing", "mileage"];

/** The template of the periodic mileage question (deliberately not "reminder_…": no reminder cap, not in the catalogue dropdown). */
export const MILEAGE_REQUEST_TEMPLATE = "mileage_request";

/** Which Konto row a template's channels follow when it is sent or falls back to another channel. */
export function prefTypeForTemplate(templateKey: string | null | undefined): MessageType {
  if (templateKey === MILEAGE_REQUEST_TEMPLATE) return "mileage";
  return templateKey?.startsWith("reminder_") ? "reminders" : "progress";
}
export const CHANNELS: Channel[] = ["push", "email", "sms"];
