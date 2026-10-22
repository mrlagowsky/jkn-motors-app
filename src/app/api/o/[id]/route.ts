import { and, eq, isNull } from "drizzle-orm";
import { mediaUrlMac, safeEqual } from "@/server/auth/crypto";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { outboundMessages } from "@/server/db/schema";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

/**
 * Approximate e-mail opens (spec §7 results). Only campaign e-mails to
 * customers who consented carry this pixel (spec §14: no tracking elsewhere).
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const s = new URL(req.url).searchParams.get("s");
  if (/^[0-9a-f-]{36}$/i.test(id) && s && safeEqual(s, mediaUrlMac(`open:${id}`))) {
    await db
      .update(outboundMessages)
      .set({ openedAt: now() })
      .where(and(eq(outboundMessages.id, id), eq(outboundMessages.kind, "marketing"), isNull(outboundMessages.openedAt)));
  }
  return new Response(GIF, { headers: { "Content-Type": "image/gif", "Cache-Control": "no-store" } });
}
