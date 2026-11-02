import { and, eq, isNull, or } from "drizzle-orm";
import { db } from "../db/client";
import { messageTemplates } from "../db/schema";
import { LEGACY_TEXTS, placeholdersOf, TEMPLATE_DEFAULTS } from "../messaging/template-defaults";

/**
 * Built-in message templates (`npm run db:seed`, idempotent): adds the
 * missing ones and upgrades a stored one to today's text only while it still
 * holds an earlier built-in version exactly (LEGACY_TEXTS), so an admin's
 * edit — even of the title alone — is never overwritten.
 */
export async function seedTemplates() {
  let added = 0;
  let upgraded = 0;
  for (const tpl of TEMPLATE_DEFAULTS) {
    const values = {
      key: tpl.key,
      channel: tpl.channel,
      kind: tpl.kind,
      labelPl: tpl.labelPl,
      subject: tpl.subject ?? null,
      bodyPl: tpl.bodyPl,
      placeholders: placeholdersOf(`${tpl.subject ?? ""} ${tpl.bodyPl}`),
    };
    const res = await db.insert(messageTemplates).values(values).onConflictDoNothing().returning({ id: messageTemplates.id });
    added += res.length;
    const legacy = LEGACY_TEXTS[`${tpl.key}:${tpl.channel}`];
    if (res.length > 0 || !legacy) continue;
    const up = await db
      .update(messageTemplates)
      .set(values)
      .where(
        and(
          eq(messageTemplates.key, tpl.key),
          eq(messageTemplates.channel, tpl.channel),
          or(
            ...legacy.map((v) =>
              and(eq(messageTemplates.bodyPl, v.body), v.subject === null ? isNull(messageTemplates.subject) : eq(messageTemplates.subject, v.subject)),
            ),
          ),
        ),
      )
      .returning({ id: messageTemplates.id });
    upgraded += up.length;
  }
  return { added, upgraded, present: TEMPLATE_DEFAULTS.length - added };
}
