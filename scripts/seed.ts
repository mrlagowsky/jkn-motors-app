/**
 * Seed data (build spec §11).
 *   npm run db:seed              reference data: categories, the catalogue (into an empty catalogue only)
 *                                and templates (adds missing ones). Safe to re-run: never overwrites admin edits.
 *   npm run db:seed:demo         + demo team and customers for local testing (refused on a live install)
 *   npm run db:demo:remove       remove all demo data in one command
 *
 * Demo accounts use the reserved .test domain and are marked by it. Their
 * shared local password is generated once into .env (DEMO_STAFF_PASSWORD);
 * TOTP codes come from `npm run dev:totp -- <email>`.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inArray, like, sql } from "drizzle-orm";
import { hashPassword } from "@/server/auth/password";
import { newTotpSecret } from "@/server/auth/totp";
import { DEFAULT_EMPLOYEE_CAPABILITIES, CAPABILITIES, NO_COSTS_CAPABILITIES } from "@/server/authz/capabilities";
import { closeDb, db } from "@/server/db/client";
import { consents, customerProfiles, outboundMessages, users, vehicles } from "@/server/db/schema";
import { isLive } from "@/server/env";
import { seedDemoWorkshop } from "@/server/seed/demo";
import { seedCategories, seedServiceActions } from "@/server/seed/reference";
import { seedTemplates } from "@/server/seed/templates";
import { stopProducer } from "@/server/jobs/boss";

const DATA_DIR = join(process.cwd(), "docs", "spec", "data");
const DEMO_DOMAIN = "demo.jkn.test";

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(DATA_DIR, file), "utf8")) as T;
}

async function seedReference() {
  console.log(`✓ ${await seedCategories()} service categories`);

  const actions = await seedServiceActions();
  if (actions.added > 0) console.log(`✓ service actions: ${actions.added} added`);
  else console.log("✓ service actions: catalogue already set up — left as it is (Administracja → Katalog)");
  if (actions.notInCatalogue.length > 0) {
    console.log(`  built-in actions not in the catalogue by name (renamed, archived under a new name, or new): ${actions.notInCatalogue.join("; ")}`);
  }

  const t = await seedTemplates();
  console.log(`✓ message templates: ${t.added} added, ${t.upgraded} upgraded, ${t.present} already present`);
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
  // One of the two mechanic's assistants (team.json, no names yet): no costs, no final quality check (R4).
  staff.push({ firstName: "Asystent", role: "employee" as const, caps: NO_COSTS_CAPABILITIES, email: `asystent@${DEMO_DOMAIN}` });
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
    ["Ewa", "Demo", "+48600000104", `ewa@${DEMO_DOMAIN}`],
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
  console.log(`✓ demo customers: ${customers.length}`);
  await seedDemoWorkshop();
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Delete rows and everything that points at them, following the database's
 * own foreign keys: referencing rows are deleted (depth first), or set to
 * null where the column allows it and the row isn't the demo's own.
 */
async function purge(tx: Tx, table: string, ids: string[], seen = new Set<string>()) {
  const todo = ids.filter((id) => !seen.has(`${table}:${id}`));
  if (todo.length === 0) return 0;
  todo.forEach((id) => seen.add(`${table}:${id}`));
  const refs = await tx.execute<{ tbl: string; col: string; del: string; nullable: boolean; has_id: boolean }>(sql`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.confdeltype AS del, NOT a.attnotnull AS nullable,
      EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = c.conrelid AND x.attname = 'id' AND NOT x.attisdropped) AS has_id
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = ${table}::regclass`);
  const list = sql.join(todo.map((id) => sql`${id}::uuid`), sql`, `);
  const isOwn = (r: { del: string; col: string }) => r.del === "c" || ["customer_id", "user_id", "current_owner_id"].includes(r.col);
  // Own rows first, so a demo employee's note on a demo customer's row is gone before the check below.
  const ordered = [...refs.rows].sort((a, b) => Number(isOwn(b)) - Number(isOwn(a)));
  for (const r of ordered) {
    if (r.del === "n") continue; // the database sets it to null
    const ref = sql.raw(`"${r.tbl.replace(/"/g, "")}"`);
    const col = sql.raw(`"${r.col}"`);
    // A demo user's own rows (as customer, their sessions, consents…) go; a
    // demo employee's name on someone else's record (who performed, who
    // checked) is cleared — or, where it can't be, nothing is removed.
    if (table === "users" && !isOwn(r)) {
      if (r.nullable) {
        await tx.execute(sql`UPDATE ${ref} SET ${col} = NULL WHERE ${col} IN (${list})`);
        continue;
      }
      const used = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${ref} WHERE ${col} IN (${list})`);
      if (used.rows[0].n > 0) {
        throw new Error(`Demo staff accounts appear on real records (${r.tbl}.${r.col}). Deactivate them in Zespół instead of removing.`);
      }
      continue;
    }
    if (r.has_id) {
      const child = await tx.execute<{ id: string }>(sql`SELECT id::text AS id FROM ${ref} WHERE ${col} IN (${list})`);
      await purge(tx, r.tbl, child.rows.map((c) => c.id), seen);
    } else {
      await tx.execute(sql`DELETE FROM ${ref} WHERE ${col} IN (${list})`);
    }
  }
  await tx.execute(sql`DELETE FROM ${sql.raw(`"${table}"`)} WHERE id IN (${list})`);
  return todo.length;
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
    await tx.update(customerProfiles).set({ contactPersonId: null }).where(inArray(customerProfiles.contactPersonId, ids));
    // The demo's cars go with their owners (visits, items, quotes, bookings, photos).
    const cars = await tx.select({ id: vehicles.id }).from(vehicles).where(inArray(vehicles.currentOwnerId, ids));
    await tx.delete(outboundMessages).where(inArray(outboundMessages.userId, ids));
    const seen = new Set<string>();
    await purge(tx, "vehicles", cars.map((c) => c.id), seen);
    const n = await purge(tx, "users", ids, seen);
    await tx.execute(sql`ALTER TABLE consents ENABLE TRIGGER consents_append_only`);
    console.log(`✓ removed ${n} demo users and ${cars.length} demo cars with their visits`);
  });
}

async function main() {
  const args = process.argv.slice(2);
  // Demo staff include an admin with a shared password: never on a live install
  // (NODE_ENV=production in .env without DEMO_MODE=on). Checked before anything is written.
  if (args.includes("--demo") && isLive()) {
    throw new Error("Demo data is not allowed on a live install (NODE_ENV=production without DEMO_MODE=on). Nothing was changed.");
  }
  if (args.includes("--remove-demo")) {
    await removeDemo();
  } else {
    await seedReference();
    if (args.includes("--demo")) await seedDemo();
  }
  await stopProducer();
  await closeDb();
}

main().catch(async (err) => {
  // A refusal reads as a sentence; anything unexpected keeps its stack for diagnosis.
  console.error(err instanceof Error && err.message.startsWith("Demo data is not allowed") ? err.message : err);
  await stopProducer();
  await closeDb();
  process.exit(1);
});
