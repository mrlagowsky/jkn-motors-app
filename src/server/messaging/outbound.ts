import { smsInfo } from "@/lib/sms";
import { db, type DbOrTx, type Tx } from "../db/client";
import { outboundMessages } from "../db/schema";
import { enqueue } from "../jobs/boss";
import { QUEUES, type OutboundSendJob } from "../jobs/queues";
import { getSettings } from "../settings/service";
import { renderEmailHtml } from "./email-html";
import { renderTemplate, type Channel, type TemplateVars } from "./templates";

export type QueueMessageInput = {
  /** Pre-generated id, when the body refers to the message (e-mail open pixel). */
  id?: string;
  userId: string | null;
  channel: Channel;
  to: string;
  templateKey: string;
  vars: TemplateVars;
  senderType?: "employee" | "system" | "campaign";
  senderId?: string | null;
  /** Copy into the recipient's in-app inbox (off for sign-in codes). */
  inInbox?: boolean;
  sendAfter?: Date | null;
  /** In-app path opened by a push notification. */
  url?: string | null;
  /**
   * Text already written by an employee (one-to-one SMS); `templateKey` then
   * only records which template it started from.
   */
  composed?: { body: string; subject?: string | null; html?: string | null; kind: "operational" | "marketing" } | null;
  /** Campaign that sends it (results, pause). */
  campaignId?: string | null;
};

export async function footerLines(conn: DbOrTx) {
  const b = await getSettings("business", conn);
  const name = b.showFormerly && b.formerly ? `${b.name}, dawniej ${b.formerly}` : b.name;
  const address = [b.address.street, b.address.postalCode, b.address.locality].filter(Boolean).join(", ");
  return [name, address, b.email, b.phone].filter((l): l is string => !!l);
}

type Composed = NonNullable<QueueMessageInput["composed"]>;

/**
 * Render a template and record the message as queued, then enqueue delivery
 * in the same transaction. Every outgoing message goes through here and the
 * worker (spec §12: one place for quiet hours, caps and consent checks).
 *
 * Returns the message id, or null when an admin switched the template off
 * for this channel in Szablony: then nothing is recorded or sent. Sign-in
 * and invite templates are never off, and text someone composed (one-to-one
 * SMS, campaigns) always goes.
 */
export function queueMessage(input: QueueMessageInput & { composed: Composed }, tx?: Tx): Promise<string>;
export function queueMessage(input: QueueMessageInput, tx?: Tx): Promise<string | null>;
export async function queueMessage(input: QueueMessageInput, tx?: Tx): Promise<string | null> {
  const run = async (t: Tx) => {
    const rendered = input.composed
      ? { key: input.templateKey, kind: input.composed.kind, subject: input.composed.subject ?? null, body: input.composed.body }
      : await renderTemplate(input.templateKey, input.channel, input.vars, t);
    if (!rendered) return null;
    const html =
      input.channel === "email"
        ? (input.composed?.html ??
          renderEmailHtml({
            subject: rendered.subject ?? "JKN Motors",
            text: rendered.body,
            footerLines: await footerLines(t),
          }))
        : null;
    const [row] = await t
      .insert(outboundMessages)
      .values({
        ...(input.id ? { id: input.id } : {}),
        userId: input.userId,
        channel: input.channel,
        kind: rendered.kind,
        templateKey: input.templateKey,
        senderType: input.senderType ?? "system",
        senderId: input.senderId ?? null,
        to: input.to,
        subject: rendered.subject,
        bodyRendered: rendered.body,
        htmlRendered: html,
        url: input.url ?? null,
        inInbox: input.inInbox ?? true,
        smsParts: input.channel === "sms" ? smsInfo(rendered.body).parts : null,
        sendAfter: input.sendAfter ?? null,
        campaignId: input.campaignId ?? null,
        createdBy: input.senderId ?? null,
      })
      .returning({ id: outboundMessages.id });
    await enqueue<OutboundSendJob>(
      QUEUES.outboundSend,
      { outboundMessageId: row.id },
      { tx: t, ...(input.sendAfter ? { startAfter: input.sendAfter } : {}) },
    );
    return row.id;
  };
  return tx ? run(tx) : db.transaction(run);
}
