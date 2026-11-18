import { and, eq } from "drizzle-orm";
import { recordConsents } from "../consents/service";
import { db } from "../db/client";
import { outboundMessages } from "../db/schema";
import { DomainError } from "../errors";
import { findShortLink } from "../notify/short-links";
import { refreshCampaignStatus } from "./send";

const CONSENT = { sms: "marketing_sms", email: "marketing_email", push: "marketing_push" } as const;

/**
 * "Rezygnacja" from a marketing message (spec §7): takes effect immediately,
 * is stored as a consent withdrawal (method opt_out_link), and withdraws any
 * marketing still queued on that channel. The page asks for one tap first,
 * so mail scanners opening the link don't unsubscribe anyone.
 */
export async function optOutByToken(token: string) {
  const link = await findShortLink(token);
  if (!link || link.scope.type !== "optout") throw new DomainError("not_found");
  const channel = link.scope.channel;
  const withdrawn = await db.transaction(async (tx) => {
    await recordConsents(tx, link.customerId, { [CONSENT[channel]]: false }, { method: "opt_out_link" }, { actorId: link.customerId });
    return tx
      .update(outboundMessages)
      .set({ status: "cancelled", error: "opted_out" })
      .where(
        and(
          eq(outboundMessages.userId, link.customerId),
          eq(outboundMessages.channel, channel),
          eq(outboundMessages.kind, "marketing"),
          eq(outboundMessages.status, "queued"),
        ),
      )
      .returning({ campaignId: outboundMessages.campaignId });
  });
  // A withdrawn send may have been a campaign's last one: the campaign finishes (or a yearly one is rescheduled).
  for (const campaignId of new Set(withdrawn.map((m) => m.campaignId).filter((x): x is string => !!x))) {
    await refreshCampaignStatus(campaignId);
  }
  return { channel };
}
