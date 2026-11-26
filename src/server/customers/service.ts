import { and, desc, eq, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { isValidNip, normalizeEmail, normalizeNip, toE164 } from "@/lib/identity";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { issueLinkToken, revokeTokens } from "../auth/tokens";
import { assertAdmin, assertCapability, assertRecentMfa, assertStaff, auditContext, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { assertCustomerData } from "../authz/privacy";
import { now } from "../clock";
import { getConsents, recordConsents, type ConsentChoices } from "../consents/service";
import { db, type Tx } from "../db/client";
import { campaigns, customerProfiles, messageTemplates, outboundMessages, users } from "../db/schema";
import { env } from "../env";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { channelLive } from "../messaging/channels";
import { queueMessage } from "../messaging/outbound";
import { SECRET_TEMPLATE_KEYS } from "../messaging/template-defaults";
import { getSettings } from "../settings/service";
import { activeVisitsByVehicle, createVehicleTx, formerVehiclesOfCustomer, vehiclesOfCustomer, type VehicleInput } from "../vehicles/service";
import { attachVehicleTx } from "../vehicles/transfer";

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
  vip?: boolean;
  vipNote?: string | null;
  /** Shown in the invite ("historię serwisową {pojazd}"). */
  vehicleLabel?: string | null;
};

function validateCustomer(input: NewCustomerInput) {
  const issues: FieldIssue[] = [];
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
  if (issues.length) throw validationError(issues);
  return { firstName, lastName, phone: phone!, email, type, companyName, nip: type === "company" ? nip : null };
}

async function assertContactFree(conn: Tx | typeof db, phone: string, email: string | null, exceptUserId?: string) {
  const dupes = await conn
    .select({ id: users.id, phone: users.phone, email: users.email })
    .from(users)
    .where(
      and(
        email ? or(eq(users.phone, phone), eq(users.email, email)) : eq(users.phone, phone),
        exceptUserId ? ne(users.id, exceptUserId) : undefined,
      ),
    );
  const phoneDupe = dupes.find((d) => d.phone === phone);
  if (phoneDupe) throw new DomainError("duplicate_phone", { userId: phoneDupe.id });
  const emailDupe = dupes.find((d) => email && d.email === email);
  if (emailDupe) throw new DomainError("duplicate_email", { userId: emailDupe.id });
}

async function createCustomerTx(tx: Tx, actor: Actor, input: NewCustomerInput) {
  assertStaff(actor);
  assertCapability(actor, "customers.create");
  if (input.vip && !hasCapability(actor.user, "customers.vip")) throw new DomainError("forbidden", { capability: "customers.vip" });
  const v = validateCustomer(input);
  await assertContactFree(tx, v.phone, v.email);
  const [user] = await tx
    .insert(users)
    .values({ role: "customer", status: "invited", firstName: v.firstName, lastName: v.lastName, phone: v.phone, email: v.email, createdBy: actor.user.id })
    .returning();
  await tx.insert(customerProfiles).values({
    userId: user.id,
    type: v.type,
    companyName: v.companyName,
    nip: v.nip,
    preferredChannel: input.preferredChannel ?? null,
    staffNotes: input.staffNotes?.trim() || null,
    vip: !!input.vip,
    vipSince: input.vip ? now() : null,
    vipNote: input.vip ? input.vipNote?.trim() || null : null,
    contactPersonId: actor.user.id,
    createdBy: actor.user.id,
  });
  await recordAudit(tx, auditContext(actor), {
    entity: "customer",
    entityId: user.id,
    action: "create",
    after: { firstName: v.firstName, lastName: v.lastName, type: v.type, companyName: v.companyName, vip: !!input.vip },
  });
  return user;
}

/** Staff create a customer at the counter (spec §3). Requires customers.create. The invite goes out automatically. */
export async function createCustomer(actor: Actor, input: NewCustomerInput) {
  return db.transaction(async (tx) => {
    const user = await createCustomerTx(tx, actor, input);
    const invite = await sendInviteTx(tx, user.id, actor.user.id, input.vehicleLabel ?? null);
    return { userId: user.id, invite };
  });
}

/**
 * The full "New customer" flow on the employee phone (spec §3): customer,
 * first car, consents given by the customer on the handed-over phone (or
 * skipped), then the invite — all or nothing.
 */
export async function createCustomerWithVehicle(
  actor: Actor,
  input: {
    customer: NewCustomerInput;
    vehicle?: VehicleInput | null;
    consents?: ConsentChoices | null;
    /**
     * "Przypisz to auto temu klientowi": an existing car without an owner becomes
     * this customer's first car instead of `vehicle` (admin, 2FA again).
     */
    attachVehicleId?: string | null;
  },
) {
  if (input.attachVehicleId) {
    assertAdmin(actor);
    const { stepUpMinutes } = await getSettings("auth");
    assertRecentMfa(actor, stepUpMinutes);
  }
  return db.transaction(async (tx) => {
    const user = await createCustomerTx(tx, actor, input.customer);
    let vehicleId: string | null = null;
    let vinWarning: string | null = null;
    let label: string | null = null;
    if (input.attachVehicleId) {
      const attached = await attachVehicleTx(tx, actor, input.attachVehicleId, user.id);
      vehicleId = attached.vehicleId;
      label = vehicleLabel(attached.car);
    } else if (input.vehicle) {
      const created = await createVehicleTx(tx, actor, user.id, input.vehicle);
      vehicleId = created.vehicle.id;
      vinWarning = created.vinWarning;
      label = vehicleLabel(created.vehicle);
    }
    if (input.consents) {
      await recordConsents(
        tx,
        user.id,
        input.consents,
        { method: "in_person_staff_device", witnessEmployeeId: actor.user.id },
        auditContext(actor),
      );
    }
    const invite = await sendInviteTx(tx, user.id, actor.user.id, label);
    return { userId: user.id, vehicleId, vinWarning, invite };
  });
}

/** Consents given later on the staff phone handed to the customer. */
export async function recordConsentsOnStaffDevice(actor: Actor, customerId: string, consents: ConsentChoices) {
  assertStaff(actor);
  assertCustomerData(actor);
  await db.transaction((tx) =>
    recordConsents(tx, customerId, consents, { method: "in_person_staff_device", witnessEmployeeId: actor.user.id }, auditContext(actor)),
  );
}

export type CustomerUpdateInput = Omit<NewCustomerInput, "vehicleLabel" | "vip" | "vipNote">;

export async function updateCustomer(actor: Actor, customerId: string, input: CustomerUpdateInput) {
  assertStaff(actor);
  assertCustomerData(actor);
  const v = validateCustomer(input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(users).where(and(eq(users.id, customerId), eq(users.role, "customer"))).limit(1);
    if (!before) throw new DomainError("not_found");
    const [profileBefore] = await tx.select().from(customerProfiles).where(eq(customerProfiles.userId, customerId)).limit(1);
    await assertContactFree(tx, v.phone, v.email, customerId);
    await tx.update(users).set({ firstName: v.firstName, lastName: v.lastName, phone: v.phone, email: v.email }).where(eq(users.id, customerId));
    const profile = {
      type: v.type,
      companyName: v.companyName,
      nip: v.nip,
      preferredChannel: input.preferredChannel ?? null,
      staffNotes: input.staffNotes?.trim() || null,
    };
    await tx.update(customerProfiles).set(profile).where(eq(customerProfiles.userId, customerId));
    await recordAudit(tx, auditContext(actor), {
      entity: "customer",
      entityId: customerId,
      action: "update",
      before: {
        firstName: before.firstName,
        lastName: before.lastName,
        phone: before.phone,
        email: before.email,
        type: profileBefore?.type,
        companyName: profileBefore?.companyName,
        nip: profileBefore?.nip,
        preferredChannel: profileBefore?.preferredChannel,
      },
      after: { firstName: v.firstName, lastName: v.lastName, phone: v.phone, email: v.email, ...profile },
    });
  });
}

/**
 * Mark or unmark VIP (capability customers.vip), with the contact person who
 * gets the VIP's reminders on the call list first (spec §5).
 */
export async function setVip(actor: Actor, customerId: string, vip: boolean, note: string | null, contactPersonId?: string | null) {
  assertStaff(actor);
  assertCapability(actor, "customers.vip");
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(customerProfiles).where(eq(customerProfiles.userId, customerId)).limit(1);
    if (!before) throw new DomainError("not_found");
    let contact = contactPersonId === undefined ? before.contactPersonId : contactPersonId;
    if (contact) {
      const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, contact)).limit(1);
      if (!u || u.role === "customer") throw validationError([{ field: "contactPersonId", code: "invalid" }]);
    }
    if (!vip) contact = before.contactPersonId;
    await tx
      .update(customerProfiles)
      .set({ vip, vipSince: vip ? before.vipSince ?? now() : null, vipNote: vip ? note?.trim() || null : null, contactPersonId: contact ?? null })
      .where(eq(customerProfiles.userId, customerId));
    await recordAudit(tx, auditContext(actor), {
      entity: "customer",
      entityId: customerId,
      action: "vip",
      before: { vip: before.vip, vipNote: before.vipNote, contactPersonId: before.contactPersonId },
      after: { vip, vipNote: note, contactPersonId: contact ?? null },
    });
  });
}

/** Customer card (spec §3): contact, VIP, consents, invite status, cars, communication log, notes. */
export async function getCustomerCard(actor: Actor, customerId: string) {
  assertStaff(actor);
  // Office view only (owner feedback 26.11.2026): the workshop view never opens the customer card.
  assertCustomerData(actor);
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) throw new DomainError("not_found");
  const [row] = await db
    .select({ user: users, profile: customerProfiles })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(eq(users.id, customerId), eq(users.role, "customer")))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  const sender = alias(users, "sender");
  const [consents, cars, log] = await Promise.all([
    getConsents(customerId),
    vehiclesOfCustomer(customerId, { includeArchived: true }),
    db
      .select({
        id: outboundMessages.id,
        channel: outboundMessages.channel,
        templateKey: outboundMessages.templateKey,
        subject: outboundMessages.subject,
        body: outboundMessages.bodyRendered,
        status: outboundMessages.status,
        sendAfter: outboundMessages.sendAfter,
        error: outboundMessages.error,
        senderType: outboundMessages.senderType,
        senderId: outboundMessages.senderId,
        senderName: sender.firstName,
        // What the message was, in words: the template's name or the campaign's.
        label: sql<string | null>`coalesce(${campaigns.name}, ${messageTemplates.labelPl})`,
        createdAt: outboundMessages.createdAt,
      })
      .from(outboundMessages)
      .leftJoin(sender, eq(sender.id, outboundMessages.senderId))
      .leftJoin(messageTemplates, and(eq(messageTemplates.key, outboundMessages.templateKey), eq(messageTemplates.channel, outboundMessages.channel)))
      .leftJoin(campaigns, eq(campaigns.id, outboundMessages.campaignId))
      .where(eq(outboundMessages.userId, customerId))
      .orderBy(desc(outboundMessages.createdAt))
      .limit(30),
  ]);
  const [active, previousCars] = await Promise.all([activeVisitsByVehicle(cars.map((c) => c.id)), formerVehiclesOfCustomer(customerId)]);
  const { passwordHash: _p, totpSecretEnc: _t, ...user } = row.user;
  return {
    user,
    profile: row.profile,
    consents,
    cars: cars.map((c) => ({ ...c, activeVisit: active.get(c.id) ?? null })),
    /** "Wcześniejsze auta": detached or moved to someone else (until = end of the latest period). */
    previousCars,
    log: log.map((m) => (m.templateKey && SECRET_TEMPLATE_KEYS.has(m.templateKey) ? { ...m, body: null, hidden: true } : { ...m, hidden: false })),
  };
}

/** Send or resend the activation invite. Previous invite links stop working once a new one goes out. */
export async function resendInvite(actor: Actor, customerId: string) {
  assertStaff(actor);
  assertCustomerData(actor);
  return db.transaction(async (tx) => {
    const cars = await vehiclesOfCustomer(customerId);
    const result = await sendInviteTx(tx, customerId, actor.user.id, cars[0] ? vehicleLabel(cars[0]) : null);
    await recordAudit(tx, auditContext(actor), { entity: "customer", entityId: customerId, action: "invite_resent", after: result });
    return result;
  });
}

async function sendInviteTx(tx: Tx, customerId: string, actorId: string | null, label: string | null) {
  const [user] = await tx.select().from(users).where(eq(users.id, customerId)).limit(1);
  if (!user || user.role !== "customer") throw new DomainError("not_found");
  if (user.status === "deactivated") throw new DomainError("invalid_state");

  // By e-mail, else SMS — only on a channel that delivers. A live install
  // without those providers sends nothing: the invite stays "not sent" and
  // an earlier invite link keeps working.
  const channel = user.email && channelLive("email") ? "email" : user.phone && channelLive("sms") ? "sms" : null;
  if (!channel) return { channel: null, to: null };
  const links = await getSettings("links", tx);
  await revokeTokens(tx, user.id, ["activation"]);
  const { token } = await issueLinkToken(tx, user.id, "activation", links.activationDays * 24 * 60, actorId);
  const link = `${env().APP_URL.replace(/\/$/, "")}/aktywacja?t=${encodeURIComponent(token)}`;
  await queueMessage(
    {
      userId: user.id,
      channel,
      to: channel === "email" ? user.email! : user.phone!,
      templateKey: "account_invite",
      vars: { imię: user.firstName, pojazd: label ?? "Twojego auta", link },
      senderType: actorId ? "employee" : "system",
      senderId: actorId,
      inInbox: false,
    },
    tx,
  );
  await tx.update(customerProfiles).set({ inviteStatus: "sent", inviteSentAt: now() }).where(eq(customerProfiles.userId, user.id));
  return { channel, to: channel === "email" ? user.email! : user.phone! };
}
