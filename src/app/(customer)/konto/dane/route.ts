import { getActor } from "@/server/auth/next";
import { exportCustomerData } from "@/server/rodo/service";

/** "Pobierz moje dane" (spec §8, right of access): the customer's own data as JSON. */
export async function GET() {
  const actor = await getActor();
  if (!actor || actor.user.role !== "customer") return new Response("Not found", { status: 404 });
  const data = await exportCustomerData(actor, actor.user.id);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="jkn-motors-moje-dane.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
