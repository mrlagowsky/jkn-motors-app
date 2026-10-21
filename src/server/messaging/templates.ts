import { and, eq } from "drizzle-orm";
import { fillPlaceholders, type TemplateVars } from "@/lib/placeholders";
import { db, type DbOrTx } from "../db/client";
import { messageTemplates } from "../db/schema";
import { TEMPLATE_DEFAULTS } from "./template-defaults";

export { fillPlaceholders, type TemplateVars };

export type Channel = "sms" | "email" | "push";

/** Is there an active template (admin copy or built-in default) for this event and channel? */
export async function hasTemplate(key: string, channel: Channel, conn: DbOrTx = db): Promise<boolean> {
  const [row] = await conn
    .select({ active: messageTemplates.active })
    .from(messageTemplates)
    .where(and(eq(messageTemplates.key, key), eq(messageTemplates.channel, channel)))
    .limit(1);
  if (row) return row.active;
  return TEMPLATE_DEFAULTS.some((t) => t.key === key && t.channel === channel);
}

export type RenderedTemplate = {
  key: string;
  kind: "operational" | "marketing";
  subject: string | null;
  body: string;
};

/** Load the active template (admin-edited copy first, built-in default second) and fill it. */
export async function renderTemplate(
  key: string,
  channel: Channel,
  vars: TemplateVars,
  conn: DbOrTx = db,
): Promise<RenderedTemplate> {
  const [row] = await conn
    .select()
    .from(messageTemplates)
    .where(and(eq(messageTemplates.key, key), eq(messageTemplates.channel, channel), eq(messageTemplates.active, true)))
    .limit(1);
  const source = row ?? TEMPLATE_DEFAULTS.find((t) => t.key === key && t.channel === channel);
  if (!source) throw new Error(`No template "${key}" for channel ${channel}`);
  return {
    key,
    kind: source.kind,
    subject: source.subject ? fillPlaceholders(source.subject, vars) : null,
    body: fillPlaceholders(source.bodyPl, vars),
  };
}
