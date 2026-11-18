import { and, asc, eq, like } from "drizzle-orm";
import { composeOneToOneSms, ONE_TO_ONE_MAX_PARTS, smsInfo } from "@/lib/sms";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertCapability, auditContext, type Actor } from "../authz/actor";
import { getConsents } from "../consents/service";
import { db } from "../db/client";
import { messageTemplates, users } from "../db/schema";
import { env } from "../env";
import { DomainError, validationError } from "../errors";
import { createShortLink } from "../notify/short-links";
import { getSettings } from "../settings/service";
import { vehiclesOfCustomer } from "../vehicles/service";
import { channelLive } from "./channels";
import { queueMessage } from "./outbound";
import { TEMPLATE_DEFAULTS } from "./template-defaults";

/** Recorded as the template key of a free-text message. */
export const FREE_TEXT_KEY = "custom_free";

/** A short link has a 128-bit token (22 characters); the preview counts with one of the same length. */
const SAMPLE_TOKEN = "x".repeat(22);

async function loadCustomer(customerId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) throw new DomainError("not_found");
  const [user] = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone, status: users.status, role: users.role })
    .from(users)
    .where(eq(users.id, customerId))
    .limit(1);
  if (!user || user.role !== "customer") throw new DomainError("not_found");
  return user;
}

/** Everything the "Wyślij SMS" screen needs: recipient, cars, templates, counter settings (spec §6). */
export async function customSmsContext(actor: Actor, customerId: string) {
  assertCapability(actor, "sms.send");
  const user = await loadCustomer(customerId);
  const [cars, consents, business, sms, stored] = await Promise.all([
    vehiclesOfCustomer(customerId),
    getConsents(customerId),
    getSettings("business"),
    getSettings("sms"),
    db
      .select()
      .from(messageTemplates)
      .where(and(like(messageTemplates.key, "custom\\_%"), eq(messageTemplates.channel, "sms")))
      .orderBy(asc(messageTemplates.labelPl)),
  ]);
  const defaults = TEMPLATE_DEFAULTS.filter((t) => t.key.startsWith("custom_") && t.channel === "sms" && !stored.some((s) => s.key === t.key));
  const templates = [
    ...stored.filter((t) => t.active).map((t) => ({ key: t.key, label: t.labelPl, body: t.bodyPl })),
    ...defaults.map((t) => ({ key: t.key, label: t.labelPl, body: t.bodyPl })),
  ];
  return {
    customer: user,
    cars: cars.map((c) => ({ id: c.id, label: vehicleLabel(c), plate: c.plate })),
    templates,
    marketingConsent: consents.marketing_sms.granted,
    vars: { imię: user.firstName, godziny: business.openingHours.pickup ?? business.openingHours.reception },
    linkSample: `${env().APP_URL.replace(/\/$/, "")}/s/${SAMPLE_TOKEN}`,
    pricePerPartGrosze: sms.pricePerPartGrosze,
    keepPolishLettersDefault: sms.keepPolishLettersDefault,
  };
}

/**
 * Send one SMS written by an employee with sms.send. The text may use
 * {imię}, {pojazd}, {link_do_auta} and {godziny}; the car link is appended
 * when missing. It is an operational message: the warning about marketing
 * consent is the employee's guide, not a block (spec §6).
 */
export async function sendCustomSms(
  actor: Actor,
  customerId: string,
  input: { text: string; vehicleId?: string | null; templateKey?: string | null; transliterate: boolean },
) {
  assertCapability(actor, "sms.send");
  const user = await loadCustomer(customerId);
  if (user.status === "deactivated") throw new DomainError("invalid_state");
  if (!user.phone) throw validationError([{ field: "text", code: "no_phone" }]);
  // A live install without an SMS provider: say so now rather than record a send that can't happen.
  if (!channelLive("sms")) throw validationError([{ field: "text", code: "sms_not_configured" }]);
  const text = input.text.trim();
  if (!text) throw validationError([{ field: "text", code: "required" }]);
  const templateKey = input.templateKey?.startsWith("custom_") ? input.templateKey : FREE_TEXT_KEY;

  // Only the customer's own current cars can be named or linked.
  const car = input.vehicleId ? (await vehiclesOfCustomer(customerId)).find((c) => c.id === input.vehicleId) : null;
  if (input.vehicleId && !car) throw validationError([{ field: "vehicleId", code: "invalid" }]);
  if (!car && text.includes("{pojazd}")) throw validationError([{ field: "vehicleId", code: "required" }]);

  const business = await getSettings("business");
  const vars = { imię: user.firstName, pojazd: car ? vehicleLabel(car) : null, godziny: business.openingHours.pickup ?? business.openingHours.reception };
  const sample = composeOneToOneSms(text, vars, { link: `${env().APP_URL.replace(/\/$/, "")}/s/${SAMPLE_TOKEN}`, transliterate: input.transliterate });
  if (smsInfo(sample).parts > ONE_TO_ONE_MAX_PARTS) throw validationError([{ field: "text", code: "too_long" }]);

  return db.transaction(async (tx) => {
    const { url } = await createShortLink(tx, {
      customerId,
      target: car ? `/garaz/${car.id}` : "/garaz",
      scope: car ? { type: "vehicle", vehicleId: car.id } : { type: "garage" },
      createdBy: actor.user.id,
    });
    const body = composeOneToOneSms(text, vars, { link: url, transliterate: input.transliterate });
    const id = await queueMessage(
      {
        userId: customerId,
        channel: "sms",
        to: user.phone!,
        templateKey,
        vars: {},
        composed: { body, kind: "operational" },
        senderType: "employee",
        senderId: actor.user.id,
        url: car ? `/garaz/${car.id}` : "/garaz",
      },
      tx,
    );
    const info = smsInfo(body);
    await recordAudit(tx, auditContext(actor), {
      entity: "customer",
      entityId: customerId,
      action: "sms_sent",
      after: { outboundMessageId: id, templateKey, vehicleId: car?.id ?? null, parts: info.parts, encoding: info.encoding },
    });
    return { id, parts: info.parts };
  });
}
