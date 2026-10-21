import { asc, eq } from "drizzle-orm";
import { ONE_TO_ONE_PLACEHOLDERS } from "@/lib/sms";
import { checkTemplate } from "@/lib/template-check";
import { recordAudit } from "../audit/log";
import { assertAdmin, auditContext, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { messageTemplates } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { placeholdersOf, SECRET_TEMPLATE_KEYS, TEMPLATE_DEFAULTS } from "./template-defaults";

type Template = typeof messageTemplates.$inferSelect;

function builtIn(t: Pick<Template, "key" | "channel">) {
  return TEMPLATE_DEFAULTS.find((d) => d.key === t.key && d.channel === t.channel) ?? null;
}

/**
 * What an admin may use in this template: what the event fills (from the
 * built-in text, so an edit can never widen it), or the one-to-one menu.
 */
export function editingRules(t: Pick<Template, "key" | "channel" | "placeholders">) {
  const oneToOne = t.key.startsWith("custom_");
  const def = builtIn(t);
  const allowed = oneToOne ? [...ONE_TO_ONE_PLACEHOLDERS] : def ? placeholdersOf(`${def.subject ?? ""} ${def.bodyPl}`) : t.placeholders;
  return {
    oneToOne,
    allowed,
    hasSubject: t.channel !== "sms",
    /** Sign-in and invite messages must always go out. */
    canDeactivate: !SECRET_TEMPLATE_KEYS.has(t.key),
    defaultText: def ? { subject: def.subject ?? null, body: def.bodyPl } : null,
  };
}

export async function listTemplates() {
  return db.select().from(messageTemplates).orderBy(asc(messageTemplates.key), asc(messageTemplates.channel));
}

export async function getTemplate(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError("not_found");
  const [row] = await db.select().from(messageTemplates).where(eq(messageTemplates.id, id)).limit(1);
  if (!row) throw new DomainError("not_found");
  return { template: row, rules: editingRules(row) };
}

/** Edit one template (spec §9): placeholders are checked, the change is audited. */
export async function updateTemplate(actor: Actor, id: string, input: { subject: string | null; bodyPl: string; active: boolean }) {
  assertAdmin(actor);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(messageTemplates).where(eq(messageTemplates.id, id)).for("update").limit(1);
    if (!before) throw new DomainError("not_found");
    const rules = editingRules(before);
    const body = input.bodyPl.replace(/\r\n/g, "\n").trim();
    const subject = rules.hasSubject ? input.subject?.trim() || null : null;
    const issues: FieldIssue[] = [];
    if (!body) issues.push({ field: "bodyPl", code: "required" });
    if (rules.hasSubject && !subject) issues.push({ field: "subject", code: "required" });
    const check = checkTemplate({ channel: before.channel, allowed: rules.allowed, oneToOne: rules.oneToOne, subject, body });
    if (check.unknown.length) issues.push({ field: "bodyPl", code: "unknown_placeholder" });
    else if (check.missingRequired.length) issues.push({ field: "bodyPl", code: "missing_placeholder" });
    else if (check.unbalanced) issues.push({ field: "bodyPl", code: "unbalanced_segment" });
    if (issues.length) throw validationError(issues);
    const active = rules.canDeactivate ? input.active : true;
    const after = { subject, bodyPl: body, active };
    await tx.update(messageTemplates).set(after).where(eq(messageTemplates.id, id));
    await recordAudit(tx, auditContext(actor), {
      entity: "message_template",
      entityId: id,
      action: "update",
      before: { subject: before.subject, bodyPl: before.bodyPl, active: before.active },
      after,
    });
  });
}

/** Back to the built-in text (subject and body). */
export async function resetTemplate(actor: Actor, id: string) {
  assertAdmin(actor);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(messageTemplates).where(eq(messageTemplates.id, id)).for("update").limit(1);
    if (!before) throw new DomainError("not_found");
    const def = builtIn(before);
    if (!def) throw new DomainError("invalid_state");
    const after = { subject: def.subject ?? null, bodyPl: def.bodyPl };
    await tx.update(messageTemplates).set(after).where(eq(messageTemplates.id, id));
    await recordAudit(tx, auditContext(actor), {
      entity: "message_template",
      entityId: id,
      action: "reset",
      before: { subject: before.subject, bodyPl: before.bodyPl },
      after,
    });
  });
}
