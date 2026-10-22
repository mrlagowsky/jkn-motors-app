import { and, eq } from "drizzle-orm";
import { vehicleLabel } from "@/lib/vehicle";
import { getActor } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { customerRequests, vehicles } from "@/server/db/schema";
import { getSettings } from "@/server/settings/service";

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const escapeIcs = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

/** "Add to calendar" for a confirmed appointment (spec §8). Owner only. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const actor = await getActor();
  if (!actor || actor.user.role !== "customer" || !/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const [row] = await db
    .select({ request: customerRequests, vehicle: vehicles })
    .from(customerRequests)
    .leftJoin(vehicles, eq(vehicles.id, customerRequests.vehicleId))
    .where(and(eq(customerRequests.id, id), eq(customerRequests.customerId, actor.user.id), eq(customerRequests.type, "appointment")))
    .limit(1);
  if (!row?.request.appointmentAt) return new Response("Not found", { status: 404 });
  const business = await getSettings("business");
  const start = row.request.appointmentAt;
  const end = new Date(start.getTime() + 60 * 60_000);
  const place = [business.name, business.address.street, business.address.locality].filter(Boolean).join(", ");
  const summary = `${business.name}: ${row.vehicle ? vehicleLabel(row.vehicle) : "wizyta"}`;
  const body = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//JKN Motors//Aplikacja serwisowa//PL",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${row.request.id}@jknmotors.pl`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${escapeIcs(summary)}`,
    `LOCATION:${escapeIcs(place)}`,
    row.request.payload.what ? `DESCRIPTION:${escapeIcs(row.request.payload.what)}` : null,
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
