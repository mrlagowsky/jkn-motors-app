import { eq, or } from "drizzle-orm";
import { isValidNip, normalizeEmail, normalizeNip, toE164 } from "@/lib/identity";
import { recordAudit } from "../audit/log";
import { revokeTokens, issueLinkToken } from "../auth/tokens";
import { assertCapability, assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import { customerProfiles, users } from "../db/schema";
import { env } from "../env";
import { DomainError } from "../errors";
import { queueMessage } from "../messaging/outbound";
import { getSettings } from "../settings/service";

export type NewCustomerInput = {
  firstName: string;
  lastName: string;
  phone: string;
  email?: string | null;
  type?: "private" | "company";
  companyName?: string | null;
  nip?: string | null;
  preferredChannel?: "sms" | "email" | "phone" | null;
  staffNotes?: string | null;
  /** Shown in the invite ("historię serwisową {pojazd}"). Phase 1 passes the first car. */
  vehicleLabel?: string | null;
};

type ValidationIssue = { field: string; code: string };

function validate(input: NewCustomerInput) {
  const issues: ValidationIssue[] = [];
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  if (!firstName) issues.push({ field: "firstName", code: "required" });
  if (!lastName) issues.push({ field: "lastName", code: "required" });
  const phone = toE164(input.phone);
  if (!phone) issues.push({ field: "phone", code: "invalid_phone" });
  const email = input.email?.trim() ? normalizeEmail(input.email) : null;
  if (input.email?.trim() && !email) issues.push({ field: "email", code: "invalid_email" });
  const type = input.type ?? "private";
  const companyName = input.companyName?.trim() || null;
  const nip = input.nip?.trim() ? normalizeNip(input.nip) : null;
  if (type === "company") {
    if (!companyName) issues.push({ field: "companyName", code: "required" });
    if (!nip || !isValidNip(nip)) issues.push({ field: "nip", code: "invalid_nip" });
  }
  if (issues.length) throw new DomainError("validation", { issues });
  return { firstName, lastName, phone: phone!, email, type, companyName, nip };
}

/**
 * Staff create a customer at the counter (spec §3). Requires customers.create.
 * The invite goes out automatically.
 */
export async function createCustomer(actor: Actor, input: NewCustomerInput) {
  assertStaff(actor);
  assertCapability(actor, "customers.create");
  const v = validate(input);

  const dupes = await db
    .select({ id: users.id, phone: users.phone, email: users.email })
    .from(users)
    .where(v.email ? or(eq(users.phone, v.phone), eq(users.email, v.email)) : eq(users.phone, v.phone));
  const phoneDupe = dupes.find((d) => d.phone === v.phone);
  if (phoneDupe) throw new DomainError("duplicate_phone", { userId: phoneDupe.id });
  const emailDupe = dupes.find((d) => v.email && d.email === v.email);
  if (emailDupe) throw new DomainError("duplicate_email", { userId: emailDupe.id });

  const ctx = auditContext(actor);
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        role: "customer",
        status: "invited",
        firstName: v.firstName,
        lastName: v.lastName,
        phone: v.phone,
        email: v.email,
        createdBy: actor.user.id,
      })
      .returning();
    await tx.insert(customerProfiles).values({
      userId: user.id,
      type: v.type,
      companyName: v.companyName,
      nip: v.nip,
      preferredChannel: input.preferredChannel ?? null,
      staffNotes: input.staffNotes?.trim() || null,
      contactPersonId: actor.user.id,
      createdBy: actor.user.id,
    });
    await recordAudit(tx, ctx, {
      entity: "customer",
      entityId: user.id,
      action: "create",
      after: { firstName: v.firstName, lastName: v.lastName, type: v.type, companyName: v.companyName },
    });
    const invite = await sendInviteTx(tx, user.id, actor.user.id, input.vehicleLabel ?? null);
    return { userId: user.id, invite };
  });
}

/** Send or resend the activation invite. Previous invite links stop working. */
export async function resendInvite(actor: Actor, customerId: string) {
  assertStaff(actor);
  return db.transaction(async (tx) => {
    const result = await sendInviteTx(tx, customerId, actor.user.id, null);
    await recordAudit(tx, auditContext(actor), {
      entity: "customer",
      entityId: customerId,
      action: "invite_resent",
      after: result,
    });
    return result;
  });
}

async function sendInviteTx(tx: Tx, customerId: string, actorId: string | null, vehicleLabel: string | null) {
  const [user] = await tx.select().from(users).where(eq(users.id, customerId)).limit(1);
  if (!user || user.role !== "customer") throw new DomainError("not_found");
  if (user.status === "deactivated") throw new DomainError("invalid_state");

  const links = await getSettings("links", tx);
  await revokeTokens(tx, user.id, ["activation"]);
  const { token } = await issueLinkToken(tx, user.id, "activation", links.activationDays * 24 * 60, actorId);
  const link = `${env().APP_URL.replace(/\/$/, "")}/aktywacja?t=${encodeURIComponent(token)}`;
  const channel = user.email ? "email" : "sms";
  await queueMessage(
    {
      userId: user.id,
      channel,
      to: (user.email ?? user.phone)!,
      templateKey: "account_invite",
      vars: { imię: user.firstName, pojazd: vehicleLabel ?? "Twojego auta", link },
      senderType: actorId ? "employee" : "system",
      senderId: actorId,
      inInbox: false,
    },
    tx,
  );
  await tx
    .update(customerProfiles)
    .set({ inviteStatus: "sent", inviteSentAt: now() })
    .where(eq(customerProfiles.userId, user.id));
  return { channel, to: channel === "email" ? user.email! : user.phone! };
}
