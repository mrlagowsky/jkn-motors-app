import { count, eq } from "drizzle-orm";
import type { Tx } from "../db/client";
import { customerProfiles, pushSubscriptions, users, type ShortLinkScope } from "../db/schema";
import { queueMessage } from "../messaging/outbound";
import { hasTemplate, type TemplateVars } from "../messaging/templates";
import { channelAllowed } from "./prefs";
import { createShortLink } from "./short-links";

/**
 * How a customer-facing operational message travels (spec §6):
 * - "sms": SMS (falls back to e-mail when there is no phone);
 * - "push_email": web push to every subscribed device plus e-mail;
 *   SMS only when the customer has neither;
 * - "auto": the customer's preferred channel, else push + e-mail, else SMS.
 * Operational messages need no marketing consent (performance of the
 * contract). Exactly one copy lands in the in-app inbox.
 */
export type NotifyChoice = "auto" | "push_email" | "sms";

export async function notifyCustomer(
  tx: Tx,
  input: {
    customerId: string;
    templateKey: string;
    vars: TemplateVars;
    /** In-app path for the customer, e.g. /garaz/<car>/wizyty/<visit>. */
    path: string;
    scope: ShortLinkScope;
    choice?: NotifyChoice;
    senderId?: string | null;
    /** Not before this time (quiet hours for scheduled messages). */
    sendAfter?: Date | null;
  },
): Promise<string[]> {
  const [row] = await tx
    .select({
      email: users.email,
      phone: users.phone,
      status: users.status,
      preferred: customerProfiles.preferredChannel,
      prefs: customerProfiles.notificationPrefs,
    })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(eq(users.id, input.customerId))
    .limit(1);
  if (!row || row.status === "deactivated") return [];
  const [{ n: subs }] = await tx
    .select({ n: count() })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, input.customerId));

  const choice = input.choice ?? "auto";
  // Progress and status messages follow the customer's "Postęp prac" channels.
  const allowed = (c: "push" | "email" | "sms") => channelAllowed(row.prefs, "progress", c);
  const available = {
    push: allowed("push") && subs > 0 && (await hasTemplate(input.templateKey, "push", tx)),
    email: allowed("email") && !!row.email && (await hasTemplate(input.templateKey, "email", tx)),
    sms: allowed("sms") && !!row.phone && (await hasTemplate(input.templateKey, "sms", tx)),
  };
  const channels: ("push" | "email" | "sms")[] = [];
  if (choice === "sms" || (choice === "auto" && row.preferred === "sms")) {
    if (available.sms) channels.push("sms");
    else if (available.email) channels.push("email");
  } else {
    if (available.push) channels.push("push");
    if (available.email) channels.push("email");
    if (channels.length === 0 && available.sms) channels.push("sms");
  }
  if (channels.length === 0) return [];

  let link: string | null = null;
  const needLink = channels.some((c) => c !== "push");
  if (needLink) {
    ({ url: link } = await createShortLink(tx, {
      customerId: input.customerId,
      target: input.path,
      scope: input.scope,
      createdBy: input.senderId ?? null,
    }));
  }

  const ids: string[] = [];
  for (const [i, channel] of channels.entries()) {
    ids.push(
      await queueMessage(
        {
          userId: input.customerId,
          channel,
          to: channel === "push" ? "push" : channel === "email" ? row.email! : row.phone!,
          templateKey: input.templateKey,
          vars: { ...input.vars, link: channel === "push" ? "" : link },
          senderType: input.senderId ? "employee" : "system",
          senderId: input.senderId ?? null,
          inInbox: i === 0,
          url: input.path,
          sendAfter: input.sendAfter ?? null,
        },
        tx,
      ),
    );
  }
  return ids;
}
