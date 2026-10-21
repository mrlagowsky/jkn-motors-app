import type { NextRequest } from "next/server";
import { exportAuditCsv, readAuditFilter } from "@/server/audit/query";
import { getActor } from "@/server/auth/next";
import { addMinutes, now } from "@/server/clock";
import { env } from "@/server/env";
import { getSettings } from "@/server/settings/service";

/**
 * Audit log CSV (spec §9). A bulk copy of personal data, so it asks for 2FA
 * again like other sensitive admin actions [PROPOZYCJA].
 */
export async function GET(req: NextRequest) {
  const actor = await getActor();
  if (!actor || actor.user.role !== "admin") return new Response("Not found", { status: 404 });
  const { stepUpMinutes } = await getSettings("auth");
  if (!actor.mfaAt || addMinutes(actor.mfaAt, stepUpMinutes) < now()) {
    const back = `/admin/dziennik${req.nextUrl.search}`;
    return Response.redirect(new URL(`/zespol/potwierdz?next=${encodeURIComponent(back)}`, env().APP_URL), 303);
  }
  const filter = readAuditFilter(Object.fromEntries(req.nextUrl.searchParams));
  const { csv } = await exportAuditCsv(actor, filter);
  const day = now().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="dziennik-zmian-${day}.csv"`,
      "cache-control": "no-store",
    },
  });
}
