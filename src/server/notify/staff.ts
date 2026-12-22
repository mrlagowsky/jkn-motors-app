import { and, eq, inArray } from "drizzle-orm";
import { isWorkshopView } from "@/lib/capabilities";
import { hasCapability } from "../authz/capabilities";
import type { Tx } from "../db/client";
import { pushSubscriptions, users } from "../db/schema";
import { env } from "../env";
import { channelLive } from "../messaging/channels";
import { queueMessage } from "../messaging/outbound";
import { hasTemplate, type TemplateVars } from "../messaging/templates";

/**
 * Templates addressed to the team, not to customers: no copy in an inbox, and
 * no second try by another channel (src/server/messaging/deliver.ts).
 */
export const STAFF_TEMPLATE_KEYS = new Set(["quote_accepted_office"]);

/**
 * A message for the office (owner 22.12.2026: "a quote accepted by the
 * customer"): every active admin and office employee — not the workshop view —
 * by push to the devices they switched on in Profil, and by e-mail, as the
 * admin set the channels. `{link}` is the full address of the staff screen.
 * `costVars` are left empty for anyone without costs.view (amounts, spec §2),
 * so the template keeps them in optional `[[ … ]]` segments.
 * Returns the queued message ids.
 */
export async function notifyOffice(
  tx: Tx,
  input: {
    templateKey: string;
    vars: TemplateVars;
    costVars?: readonly string[];
    path: string;
    channels: { push: boolean; email: boolean };
    exceptUserId?: string | null;
  },
): Promise<string[]> {
  const staff = await tx
    .select({ id: users.id, role: users.role, capabilities: users.capabilities, email: users.email })
    .from(users)
    .where(and(inArray(users.role, ["employee", "admin"]), eq(users.status, "active")));
  const office = staff.filter((u) => !isWorkshopView(u) && u.id !== input.exceptUserId);
  if (office.length === 0) return [];
  const push = input.channels.push && channelLive("push") && (await hasTemplate(input.templateKey, "push", tx));
  const email = input.channels.email && channelLive("email") && (await hasTemplate(input.templateKey, "email", tx));
  const withDevice = push
    ? new Set(
        (await tx.selectDistinct({ userId: pushSubscriptions.userId }).from(pushSubscriptions).where(inArray(pushSubscriptions.userId, office.map((u) => u.id)))).map(
          (r) => r.userId,
        ),
      )
    : new Set<string>();
  const link = `${env().APP_URL.replace(/\/$/, "")}${input.path}`;
  const ids: string[] = [];
  for (const u of office) {
    const sends: { channel: "push" | "email"; to: string }[] = [];
    if (push && withDevice.has(u.id)) sends.push({ channel: "push", to: "push" });
    if (email && u.email) sends.push({ channel: "email", to: u.email });
    // No amounts for someone who may not see costs — not even in their inbox or on a lock screen.
    const vars: TemplateVars = { ...input.vars };
    if (!hasCapability(u, "costs.view")) for (const k of input.costVars ?? []) vars[k] = null;
    for (const s of sends) {
      const id = await queueMessage(
        {
          userId: u.id,
          channel: s.channel,
          to: s.to,
          templateKey: input.templateKey,
          vars: { ...vars, link: s.channel === "push" ? "" : link },
          senderType: "system",
          inInbox: false,
          url: input.path,
        },
        tx,
      );
      if (id) ids.push(id);
    }
  }
  return ids;
}
