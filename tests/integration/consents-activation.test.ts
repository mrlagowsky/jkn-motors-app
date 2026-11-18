import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { CONSENTS_SHOWN, CUSTOMER_TOGGLES, readConsentChoices, toggleState, type CustomerToggle } from "@/lib/consents";
import { completeActivation } from "@/server/auth/customer-flows";
import { issueLinkToken } from "@/server/auth/tokens";
import { getConsents } from "@/server/consents/service";
import { createCustomerWithVehicle, recordConsentsOnStaffDevice } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { consents } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { actorFor, createStaff, META, resetDb } from "../helpers/db";

beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

/** What a consent form posts: a marker per toggle it showed, "on" for each checked one. */
function submitted(checked: Partial<Record<CustomerToggle, boolean>>, opts: { prefix?: string; shown?: readonly CustomerToggle[] } = {}) {
  const form = new FormData();
  for (const toggle of opts.shown ?? CUSTOMER_TOGGLES) {
    form.append(CONSENTS_SHOWN, toggle);
    if (checked[toggle]) form.append(`${opts.prefix ?? ""}${toggle}`, "on");
  }
  return form;
}

async function counterCustomer() {
  const staff = await createStaff({ email: "bartek@t.test", capabilities: ["customers.create"] });
  // Spec §3: the customer sets the toggles on the employee's phone at the counter.
  const created = await createCustomerWithVehicle(actorFor(staff), {
    customer: { firstName: "Ola", lastName: "Nowak", phone: "600 300 400", email: "ola@t.test", type: "private" },
    vehicle: null,
    consents: readConsentChoices(submitted({ service_reminders: true, media_use: true }, { prefix: "consent_" }), "consent_"),
  });
  return { staff, customerId: created.userId };
}

describe("consents from the counter survive the invite link (spec §3)", () => {
  it("the activation form shows them as given, and pressing \"Aktywuj konto\" keeps them", async () => {
    const { customerId } = await counterCustomer();
    const atCounter = await getConsents(customerId);
    expect(atCounter.service_reminders).toMatchObject({ granted: true, method: "in_person_staff_device" });
    const rows = (await db.select().from(consents).where(eq(consents.userId, customerId))).length;
    expect(rows).toBe(2);

    // The invite page pre-fills the toggles from the stored state; the customer just confirms.
    const { token } = await issueLinkToken(db, customerId, "activation", 7 * 24 * 60);
    const form = submitted(toggleState(atCounter));
    const res = await completeActivation(token, { firstName: "Ola", lastName: "Nowak", consents: readConsentChoices(form) }, META);
    expect(res.ok).toBe(true);

    const after = await getConsents(customerId);
    expect(after.service_reminders).toMatchObject({ granted: true, method: "in_person_staff_device" });
    expect(after.media_use.granted).toBe(true);
    expect(after.marketing_sms.granted).toBe(false);
    expect((await db.select().from(consents).where(eq(consents.userId, customerId))).length).toBe(rows);
  });

  it("a toggle the form didn't show is never recorded as withdrawn; one switched off is", async () => {
    const { staff, customerId } = await counterCustomer();
    // E.g. a page cached before an upgrade, showing only the marketing toggles.
    await recordConsentsOnStaffDevice(
      actorFor(staff),
      customerId,
      readConsentChoices(submitted({ marketing_sms: true }, { prefix: "consent_", shown: ["marketing_sms", "marketing_email"] }), "consent_"),
    );
    let state = await getConsents(customerId);
    expect(state.service_reminders.granted).toBe(true);
    expect(state.media_use.granted).toBe(true);
    expect(state.marketing_sms.granted).toBe(true);

    // The customer switches media use off in the full form: that one is recorded.
    const { token } = await issueLinkToken(db, customerId, "activation", 7 * 24 * 60);
    const form = submitted({ ...toggleState(state), media_use: false });
    await completeActivation(token, { firstName: "Ola", lastName: "Nowak", consents: readConsentChoices(form) }, META);
    state = await getConsents(customerId);
    expect(state.media_use).toMatchObject({ granted: false, method: "app" });
    expect(state.service_reminders).toMatchObject({ granted: true, method: "in_person_staff_device" });
  });
});
