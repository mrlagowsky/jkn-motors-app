import { and, eq } from "drizzle-orm";
import { fillPlaceholders, type TemplateVars } from "@/lib/placeholders";
import { db, type DbOrTx } from "../db/client";
import { messageTemplates } from "../db/schema";
import { SECRET_TEMPLATE_KEYS, TEMPLATE_DEFAULTS } from "./template-defaults";

export { fillPlaceholders, type TemplateVars };

export type Channel = "sms" | "email" | "push";

type Source = { kind: "operational" | "marketing"; subject?: string | null; bodyPl: string };

/**
 * The text a message is built from: the admin-edited copy first, the
 * built-in default second. "off": an admin switched it off in Szablony, so
 * it is not sent on this channel — the built-in text never stands in for it.
 * Sign-in and invite templates can't be switched off.
 */
async function templateSource(key: string, channel: Channel, conn: DbOrTx): Promise<Source | "off" | null> {
  const [row] = await conn
    .select()
    .from(messageTemplates)
    .where(and(eq(messageTemplates.key, key), eq(messageTemplates.channel, channel)))
    .limit(1);
  if (row && !row.active && !SECRET_TEMPLATE_KEYS.has(key)) return "off";
  return row ?? TEMPLATE_DEFAULTS.find((t) => t.key === key && t.channel === channel) ?? null;
}

/** Is there an active template (admin copy or built-in default) for this event and channel? */
export async function hasTemplate(key: string, channel: Channel, conn: DbOrTx = db): Promise<boolean> {
  const source = await templateSource(key, channel, conn);
  return source !== null && source !== "off";
}

/** Did an admin switch this template off for this channel? */
export async function templateOff(key: string, channel: Channel, conn: DbOrTx = db): Promise<boolean> {
  return (await templateSource(key, channel, conn)) === "off";
}

export type RenderedTemplate = {
  key: string;
  kind: "operational" | "marketing";
  subject: string | null;
  body: string;
};

/** Load the template and fill it; null when it is switched off for this channel. */
export async function renderTemplate(
  key: string,
  channel: Channel,
  vars: TemplateVars,
  conn: DbOrTx = db,
): Promise<RenderedTemplate | null> {
  const source = await templateSource(key, channel, conn);
  if (source === "off") return null;
  if (!source) throw new Error(`No template "${key}" for channel ${channel}`);
  return {
    key,
    kind: source.kind,
    subject: source.subject ? fillPlaceholders(source.subject, vars) : null,
    body: fillPlaceholders(source.bodyPl, vars),
  };
}
