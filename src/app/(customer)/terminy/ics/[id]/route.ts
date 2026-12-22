import { and, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { describeJob } from "@/lib/booking";
import { warsawTime } from "@/lib/calendar";
import { vehicleLabel } from "@/lib/vehicle";
import { getActor } from "@/server/auth/next";
import { bookingConfig } from "@/server/booking/service";
import { db } from "@/server/db/client";
import { appointments, customerRequests, vehicles } from "@/server/db/schema";
import { getSettings } from "@/server/settings/service";

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
// Every line break (also a lone CR) becomes "\n": typed text can't start a property of its own.
const escapeIcs = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");

/** The visit date as start, vehicle and description: a booking, or a date confirmed on a request. Owner only. */
async function findDate(id: string, customerId: string) {
  const [booking] = await db
    .select({ appointment: appointments, vehicle: vehicles })
    .from(appointments)
    .innerJoin(vehicles, eq(vehicles.id, appointments.vehicleId))
    .where(and(eq(appointments.id, id), eq(appointments.customerId, customerId), eq(appointments.status, "scheduled")))
    .limit(1);
  if (booking) {
    const c = await bookingConfig();
    const a = booking.appointment;
    const t = await getTranslations({ locale: "pl", namespace: "bookingServices" });
    return {
      start: warsawTime(a.day, a.arrivalTime ?? c.openFrom),
      // No hour yet: the whole of opening hours.
      end: a.arrivalTime ? null : warsawTime(a.day, c.openTo),
      vehicle: booking.vehicle,
      what: describeJob(a.services, a.what, (k) => t(k)) || null,
    };
  }
  const [row] = await db
    .select({ request: customerRequests, vehicle: vehicles })
    .from(customerRequests)
    .leftJoin(vehicles, eq(vehicles.id, customerRequests.vehicleId))
    .where(and(eq(customerRequests.id, id), eq(customerRequests.customerId, customerId), eq(customerRequests.type, "appointment")))
    .limit(1);
  // A date called off (or given up for another) is no longer in the calendar.
  if (!row?.request.appointmentAt || row.request.status !== "closed" || row.request.outcome !== "booked") return null;
  const t = await getTranslations({ locale: "pl", namespace: "bookingServices" });
  return { start: row.request.appointmentAt, end: null, vehicle: row.vehicle, what: describeJob(row.request.payload.services ?? [], row.request.payload.what, (k) => t(k)) || null };
}

/** "Add to calendar" for a confirmed visit date (spec §8). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const actor = await getActor();
  if (!actor || actor.user.role !== "customer" || !/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const date = await findDate(id, actor.user.id);
  if (!date) return new Response("Not found", { status: 404 });
  const business = await getSettings("business");
  const end = date.end ?? new Date(date.start.getTime() + 60 * 60_000);
  const place = [business.name, business.address.street, business.address.locality].filter(Boolean).join(", ");
  const summary = `${business.name}: ${date.vehicle ? vehicleLabel(date.vehicle) : "wizyta"}`;
  const body = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//JKN Motors//Aplikacja serwisowa//PL",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${id}@jknmotors.pl`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(date.start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${escapeIcs(summary)}`,
    `LOCATION:${escapeIcs(place)}`,
    date.what ? `DESCRIPTION:${escapeIcs(date.what)}` : null,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
  return new Response(`${body}\r\n`, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="jkn-wizyta.ics"`,
      "Cache-Control": "private, no-store",
    },
  });
}
