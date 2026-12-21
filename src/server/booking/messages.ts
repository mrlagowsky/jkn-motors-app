import { and, eq, inArray } from "drizzle-orm";
import { sendTimeBefore, warsawParts, warsawTime, weekdayOf } from "@/lib/calendar";
import { vehicleLabel } from "@/lib/vehicle";
import { now } from "../clock";
import type { Tx } from "../db/client";
import { outboundMessages, users, vehicles } from "../db/schema";
import { queueMessage } from "../messaging/outbound";
import { hasTemplate } from "../messaging/templates";
import { notifyCustomer } from "../notify/service";
import { createShortLink } from "../notify/short-links";
import { getSettings } from "../settings/service";

/**
 * Messages around a confirmed visit date (spec §8), shared by staff-confirmed
 * requests and bookings: the confirmation with "Add to calendar", and a
 * reminder the day before at 10:00 (quiet hours apply).
 */

const REMINDER_KEYS = ["appointment_reminder", "appointment_reminder_ahead"];

export function appointmentVars(at: Date) {
  const p = warsawParts(at);
  return {
    data: `${String(p.day).padStart(2, "0")}.${String(p.month).padStart(2, "0")}.${p.year}`,
    godzina: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
  };
}

const ON_WEEKDAY = ["", "W poniedziałek", "We wtorek", "W środę", "W czwartek", "W piątek", "W sobotę", "W niedzielę"];

/** "W poniedziałek 26.10" for a reminder sent more than a day ahead. */
export function dayPhrase(day: string) {
  return `${ON_WEEKDAY[weekdayOf(day)]} ${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

/** The queued day-before reminder of a date that changed or was cancelled. */
export async function cancelAppointmentReminders(tx: Tx, customerId: string, path: string) {
  await tx
    .update(outboundMessages)
    .set({ status: "cancelled", error: "rescheduled" })
    .where(
      and(
        eq(outboundMessages.userId, customerId),
        inArray(outboundMessages.templateKey, REMINDER_KEYS),
        eq(outboundMessages.url, path),
        eq(outboundMessages.status, "queued"),
      ),
    );
}

/**
 * `time` null: the customer comes some time during opening hours — the
 * messages say "godz. 08:00–18:00". `proposedInsteadOf`: none of the
 * customer's days was free, this one is the workshop's proposal — the message
 * says their date ("23.12") is taken (owner 22.12.2026).
 */
export async function sendAppointmentMessages(
  tx: Tx,
  opts: { customerId: string; vehicleId: string; day: string; time: string | null; path: string; senderId: string | null; proposedInsteadOf?: string | null },
) {
  const { openFrom, openTo } = await getSettings("booking", tx);
  const at = warsawTime(opts.day, opts.time ?? openFrom);
  const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, opts.vehicleId)).limit(1);
  const [customer] = await tx.select({ phone: users.phone, firstName: users.firstName }).from(users).where(eq(users.id, opts.customerId)).limit(1);
  const vars = { data: appointmentVars(at).data, godzina: opts.time ?? `${openFrom}–${openTo}`, pojazd: vehicle ? vehicleLabel(vehicle) : "" };
  await notifyCustomer(tx, {
    customerId: opts.customerId,
    templateKey: opts.proposedInsteadOf ? "appointment_proposed" : "appointment_confirmed",
    vars: opts.proposedInsteadOf ? { ...vars, imię: customer?.firstName ?? "", prośba: opts.proposedInsteadOf } : vars,
    path: opts.path,
    scope: { type: "garage" },
    choice: "auto",
    senderId: opts.senderId,
  });
  // A new date replaces the reminder of an earlier one.
  await cancelAppointmentReminders(tx, opts.customerId, opts.path);
  // The day before at 10:00; when that day has no sending (Sunday, a
  // holiday), the last day before it that has, naming the day instead of "Jutro".
  const send = sendTimeBefore(opts.day, "10:00", await getSettings("quietHours", tx));
  const key = send?.daysBefore === 1 ? "appointment_reminder" : "appointment_reminder_ahead";
  // Not at all when an admin switched the reminder off in Szablony.
  if (customer?.phone && send && send.at > now() && (await hasTemplate(key, "sms", tx))) {
    const { url: link } = await createShortLink(tx, { customerId: opts.customerId, target: "/terminy", scope: { type: "garage" }, createdBy: opts.senderId });
    await queueMessage(
      {
        userId: opts.customerId,
        channel: "sms",
        to: customer.phone,
        templateKey: key,
        vars: { ...vars, dzień: dayPhrase(opts.day), link },
        senderType: "system",
        sendAfter: send.at,
        url: opts.path,
        inInbox: true,
      },
      tx,
    );
  }
}
