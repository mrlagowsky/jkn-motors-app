import type { NextRequest } from "next/server";
import { getActor } from "@/server/auth/next";
import { addMinutes, now } from "@/server/clock";
import { customersCsv } from "@/server/customers/list";
import { env } from "@/server/env";
import { getSettings } from "@/server/settings/service";

/** Customer list CSV (spec §9) — a bulk copy of personal data: 2FA again (like the audit export). */
export async function GET(req: NextRequest) {
  const actor = await getActor();
  if (!actor || actor.user.role !== "admin") return new Response("Not found", { status: 404 });
  const { stepUpMinutes } = await getSettings("auth");
  if (!actor.mfaAt || addMinutes(actor.mfaAt, stepUpMinutes) < now()) {
    return Response.redirect(new URL(`/zespol/potwierdz?next=${encodeURIComponent(`/admin/klienci${req.nextUrl.search}`)}`, env().APP_URL), 303);
  }
  const sp = req.nextUrl.searchParams;
  const csv = await customersCsv(actor, { q: sp.get("q"), vip: sp.get("vip") === "1", noConsent: sp.get("zgody") === "0", notActivated: sp.get("konto") === "0" });
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="klienci-${now().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
