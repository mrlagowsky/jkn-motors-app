import { getActor } from "@/server/auth/next";
import { env } from "@/server/env";
import { isDomainError } from "@/server/errors";
import { exportCustomerData } from "@/server/rodo/service";

/** RODO: a customer's full data as JSON, for an access request (admin, 2FA again — A-46). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const actor = await getActor();
  if (!actor || actor.user.role !== "admin" || !/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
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
    // Back to the customer card after the code; the download is one tap from there.
    if (isDomainError(err) && err.code === "step_up_required") {
      return Response.redirect(new URL(`/zespol/potwierdz?next=${encodeURIComponent(`/klienci/${id}`)}`, env().APP_URL), 303);
    }
    if (isDomainError(err)) return new Response("Not found", { status: 404 });
    throw err;
  }
}
