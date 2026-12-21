import { count, eq } from "drizzle-orm";
import type { Tx } from "../db/client";
import { customerProfiles, pushSubscriptions, users, type ShortLinkScope } from "../db/schema";
import { channelLive } from "../messaging/channels";
import { queueMessage } from "../messaging/outbound";
import { hasTemplate, type TemplateVars } from "../messaging/templates";
import { channelAllowed, type Channel, type MessageType } from "./prefs";
import { createShortLink } from "./short-links";

/**
 * How a customer-facing operational message travels (spec §6):
 * - "sms": SMS (falls back to e-mail when there is no phone);
 * - "push_email": web push to every subscribed device plus e-mail;
 *   SMS only when the customer has neither;
 * - "auto": the customer's preferred channel, else push + e-mail, else SMS.
 * Only channels whose provider is set up count (on a live install without
 * an SMS or e-mail provider those channels deliver nothing). Operational
 * messages need no marketing consent (performance of the contract). Exactly
 * one copy lands in the in-app inbox.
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
    /** Which Konto row's channels count (default "progress": Postęp prac). */
    prefType?: MessageType;
    /** Only these channels may be used (e.g. the ones an admin enabled for this message); default all. */
    channels?: readonly Channel[];
    /** Send the SMS too, not only when push and e-mail can't reach the customer ("ready for pickup"). */
    alsoSms?: boolean;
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
  // Progress and status messages follow the customer's "Postęp prac" channels (unless the caller names another row).
  const prefType = input.prefType ?? "progress";
  const allowed = (c: Channel) => (!input.channels || input.channels.includes(c)) && channelAllowed(row.prefs, prefType, c);
  const reachable: Record<Channel, boolean> = {
    push: allowed("push") && subs > 0 && (await hasTemplate(input.templateKey, "push", tx)),
    email: allowed("email") && !!row.email && (await hasTemplate(input.templateKey, "email", tx)),
    sms: allowed("sms") && !!row.phone && (await hasTemplate(input.templateKey, "sms", tx)),
  };
  const pick = (ok: (c: Channel) => boolean) => {
    const out: Channel[] = [];
    if (choice === "sms" || (choice === "auto" && row.preferred === "sms")) {
      if (ok("sms")) out.push("sms");
      else if (ok("email")) out.push("email");
    } else {
      if (ok("push")) out.push("push");
      if (ok("email")) out.push("email");
      if ((out.length === 0 || input.alsoSms) && ok("sms")) out.push("sms");
    }
    return out;
  };
  let channels = pick((c) => reachable[c] && channelLive(c));
  // No channel can deliver it now (a live install without these providers):
  // one copy still lands in the in-app inbox. It fails on the way out
  // ("provider_not_configured"), so staff see in Do kontaktu that the
  // customer wasn't told.
  if (channels.length === 0) channels = pick((c) => reachable[c]).slice(0, 1);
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
  for (const channel of channels) {
    const id = await queueMessage(
      {
        userId: input.customerId,
        channel,
        to: channel === "push" ? "push" : channel === "email" ? row.email! : row.phone!,
        templateKey: input.templateKey,
        vars: { ...input.vars, link: channel === "push" ? "" : link },
        senderType: input.senderId ? "employee" : "system",
        senderId: input.senderId ?? null,
        inInbox: ids.length === 0,
        url: input.path,
        sendAfter: input.sendAfter ?? null,
      },
      tx,
    );
    // null: the template was switched off for this channel in the meantime.
    if (id) ids.push(id);
  }
  return ids;
}
