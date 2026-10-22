import { getActor } from "@/server/auth/next";
import { getCampaign } from "@/server/campaigns/service";
import { isDomainError } from "@/server/errors";
import { guestListCsv } from "@/server/events/service";

/** Guest list export (spec §7). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const actor = await getActor();
  if (!actor || actor.user.role !== "admin") return new Response("Not found", { status: 404 });
  try {
    const { event } = await getCampaign(actor, id);
    if (!event) return new Response("Not found", { status: 404 });
    const csv = await guestListCsv(actor, event.id);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="goscie-${event.startsAt.toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (isDomainError(err)) return new Response("Not found", { status: 404 });
    throw err;
  }
}
