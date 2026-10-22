import { getActor } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { exportCustomerData } from "@/server/rodo/service";

/** RODO: a customer's full data as JSON, for an access request (admin). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const actor = await getActor();
  if (!actor || actor.user.role !== "admin") return new Response("Not found", { status: 404 });
  try {
    const data = await exportCustomerData(actor, id);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="klient-${id.slice(0, 8)}.json"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (isDomainError(err)) return new Response("Not found", { status: 404 });
    throw err;
  }
}
