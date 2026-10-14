import { and, eq } from "drizzle-orm";
import { db, type DbOrTx } from "../db/client";
import { messageTemplates } from "../db/schema";
import { TEMPLATE_DEFAULTS } from "./template-defaults";

export type Channel = "sms" | "email" | "push";
export type TemplateVars = Record<string, string | number | null | undefined>;

/** Replace {placeholder} tokens. Missing values render as an empty string. */
export function fillPlaceholders(body: string, vars: TemplateVars): string {
  return body.replace(/\{([\p{L}_]+)\}/gu, (whole, name: string) => {
    if (!(name in vars)) return whole;
    const v = vars[name];
    return v == null ? "" : String(v);
  });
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
