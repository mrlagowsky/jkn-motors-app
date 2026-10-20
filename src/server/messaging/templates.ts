import { and, eq } from "drizzle-orm";
import { db, type DbOrTx } from "../db/client";
import { messageTemplates } from "../db/schema";
import { TEMPLATE_DEFAULTS } from "./template-defaults";

export type Channel = "sms" | "email" | "push";
export type TemplateVars = Record<string, string | number | null | undefined>;

const PLACEHOLDER = /\{([\p{L}_]+)\}/gu;

/**
 * Replace {placeholder} tokens. Missing values render as an empty string.
 * An optional segment "[[ Godziny: {godziny}.]]" is kept only when every
 * placeholder inside it has a value — so unknown ([BRAK]) facts such as
 * opening hours never leave a dangling "Godziny: ." in a message.
 */
export function fillPlaceholders(body: string, vars: TemplateVars): string {
  const withSegments = body.replace(/\[\[([\s\S]*?)\]\]/g, (_whole, inner: string) => {
    const names = [...inner.matchAll(PLACEHOLDER)].map((m) => m[1]);
    const allPresent = names.every((n) => vars[n] != null && String(vars[n]).trim() !== "");
    return allPresent ? inner : "";
  });
  return withSegments.replace(PLACEHOLDER, (whole, name: string) => {
    if (!(name in vars)) return whole;
    const v = vars[name];
    return v == null ? "" : String(v);
  });
}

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
