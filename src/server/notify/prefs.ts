import type { NotificationPrefs } from "../db/schema";

export type MessageType = keyof NotificationPrefs;
export type Channel = "sms" | "email" | "push";

/**
 * Konto → Powiadomienia (spec §6): the customer picks channels for Postęp prac,
 * Przypomnienia and Oferty i wydarzenia. Anything not switched off is allowed;
 * consents still decide whether reminders and marketing may be sent at all.
 */
export function channelAllowed(prefs: NotificationPrefs | null | undefined, type: MessageType, channel: Channel): boolean {
  return prefs?.[type]?.[channel] !== false;
}

export const MESSAGE_TYPES: MessageType[] = ["progress", "reminders", "marketing"];
export const CHANNELS: Channel[] = ["push", "email", "sms"];
