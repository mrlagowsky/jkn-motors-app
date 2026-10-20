/**
 * Seed data (build spec §11).
 *   npm run db:seed              reference data: categories, catalogue, templates (idempotent, never overwrites admin edits)
 *   npm run db:seed:demo         + demo team and customers for local testing
 *   npm run db:demo:remove       remove all demo data in one command
 *
 * Demo accounts use the reserved .test domain and are marked by it. Their
 * shared local password is generated once into .env (DEMO_STAFF_PASSWORD);
 * TOTP codes come from `npm run dev:totp -- <email>`.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { hashPassword } from "@/server/auth/password";
import { newTotpSecret } from "@/server/auth/totp";
import { DEFAULT_EMPLOYEE_CAPABILITIES, CAPABILITIES } from "@/server/authz/capabilities";
import { closeDb, db } from "@/server/db/client";
import { consents, customerProfiles, messageTemplates, serviceActions, serviceCategories, users } from "@/server/db/schema";
import { LEGACY_BODIES, placeholdersOf, TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";
import { CATALOG_SEED } from "@/server/seed/catalog";

const DATA_DIR = join(process.cwd(), "docs", "spec", "data");
const DEMO_DOMAIN = "demo.jkn.test";

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(DATA_DIR, file), "utf8")) as T;
}

async function seedReference() {
  const services = readJson<{ categories: { id: string; name: string; items: { id: string; name: string; desc: string }[] }[] }>(
    "services.json",
  );
  for (const [i, c] of services.categories.entries()) {
    await db
      .insert(serviceCategories)
      .values({ id: c.id, name: c.name, sortOrder: i, items: c.items })
      .onConflictDoUpdate({ target: serviceCategories.id, set: { name: c.name, sortOrder: i, items: c.items } });
  }
  console.log(`✓ ${services.categories.length} service categories`);

  let added = 0;
  for (const a of CATALOG_SEED) {
    const res = await db
      .insert(serviceActions)
      .values({ ...a })
      .onConflictDoNothing({ target: serviceActions.namePl })
      .returning({ id: serviceActions.id });
    added += res.length;
  }
  console.log(`✓ service actions: ${added} added, ${CATALOG_SEED.length - added} already present`);

  let tAdded = 0;
  let tUpgraded = 0;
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
    tAdded += res.length;
    // Upgrade built-in texts that no admin has edited.
    const legacy = LEGACY_BODIES[`${tpl.key}:${tpl.channel}`];
    if (res.length === 0 && legacy) {
      const up = await db
        .update(messageTemplates)
        .set(values)
        .where(and(eq(messageTemplates.key, tpl.key), eq(messageTemplates.channel, tpl.channel), inArray(messageTemplates.bodyPl, legacy)))
        .returning({ id: messageTemplates.id });
      tUpgraded += up.length;
    }
  }
  console.log(`✓ message templates: ${tAdded} added, ${tUpgraded} upgraded, ${TEMPLATE_DEFAULTS.length - tAdded} already present`);
}

function demoPassword(): string {
  if (process.env.DEMO_STAFF_PASSWORD) return process.env.DEMO_STAFF_PASSWORD;
  const pw = `jkn-demo-${randomBytes(9).toString("base64url")}`;
  appendFileSync(".env", `\n# Local demo staff password (seed). Not used in production.\nDEMO_STAFF_PASSWORD=${pw}\n`);
  console.log("✓ generated DEMO_STAFF_PASSWORD into .env");
  return pw;
}

async function seedDemo() {
  const team = readJson<{ members: { name: string | null; role: string; app_role_proposal: string }[] }>("team.json");
  const passwordHash = await hashPassword(demoPassword());
  const staff = team.members
    .filter((m) => m.name)
    .map((m) => {
      const isAdmin = m.app_role_proposal === "admin";
      // Bartek: "employee with all capabilities" until the owner decides (open question).
      const caps = m.app_role_proposal === "manager" ? [...CAPABILITIES] : DEFAULT_EMPLOYEE_CAPABILITIES;
      const slug = m.name!.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
      return { firstName: m.name!, role: isAdmin ? ("admin" as const) : ("employee" as const), caps: isAdmin ? [] : caps, email: `${slug}@${DEMO_DOMAIN}` };
    });
  for (const s of staff) {
    const { sealed } = newTotpSecret();
    await db
      .insert(users)
      .values({
        role: s.role,
        status: "active",
        firstName: s.firstName,
        lastName: "",
        email: s.email,
        capabilities: s.caps,
        passwordHash,
        totpSecretEnc: sealed,
        totpEnabledAt: new Date(),
      })
      .onConflictDoNothing();
  }
  console.log(`✓ demo team: ${staff.map((s) => s.email).join(", ")}`);

  const customers = [
    ["Marcin", "Demo", "+48600000101", `marcin@${DEMO_DOMAIN}`],
    ["Ola", "Demo", "+48600000102", `ola@${DEMO_DOMAIN}`],
    ["Tomasz", "Demo", "+48600000103", null],
  ] as const;
  for (const [firstName, lastName, phone, email] of customers) {
    const [u] = await db
      .insert(users)
      .values({ role: "customer", status: "active", firstName, lastName, phone, email })
      .onConflictDoNothing()
      .returning({ id: users.id });
    if (u) {
      await db.insert(customerProfiles).values({ userId: u.id, inviteStatus: "activated", activatedAt: new Date() });
    }
  }
  console.log(`✓ demo customers: ${customers.length} (cars, visits and photos join in phase 1)`);
}

async function removeDemo() {
  await db.transaction(async (tx) => {
    const demo = await tx
      .select({ id: users.id })
      .from(users)
      .where(like(users.email, `%@${DEMO_DOMAIN}`));
    const phones = await tx
      .select({ id: users.id })
      .from(users)
      .where(like(users.phone, "+486000001%"));
    const ids = [...new Set([...demo, ...phones].map((r) => r.id))];
    if (ids.length === 0) return;
    // Demo cleanup is the one place consents may be deleted.
    await tx.execute(sql`ALTER TABLE consents DISABLE TRIGGER consents_append_only`);
    await tx.delete(consents).where(inArray(consents.userId, ids));
    await tx.execute(sql`ALTER TABLE consents ENABLE TRIGGER consents_append_only`);
    await tx.update(customerProfiles).set({ contactPersonId: null }).where(inArray(customerProfiles.contactPersonId, ids));
    await tx.delete(users).where(inArray(users.id, ids));
    console.log(`✓ removed ${ids.length} demo users`);
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--remove-demo")) {
    await removeDemo();
  } else {
    await seedReference();
    if (args.includes("--demo")) {
      if (process.env.NODE_ENV === "production") throw new Error("Demo data is not allowed in production");
      await seedDemo();
    }
  }
  await closeDb();
}

main().catch(async (err) => {
  console.error(err);
  await closeDb();
  process.exit(1);
});
