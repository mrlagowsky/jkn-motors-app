import { readFileSync } from "node:fs";
import { desc, eq, sql } from "drizzle-orm";
import { generate } from "otplib";
import { hashPassword } from "@/server/auth/password";
import { newTotpSecret } from "@/server/auth/totp";
import { decryptSecret } from "@/server/auth/crypto";
import type { Actor } from "@/server/authz/actor";
import { db } from "@/server/db/client";
import { customerProfiles, outboundMessages, serviceActions, serviceCategories, users } from "@/server/db/schema";
import type { SessionUser } from "@/server/auth/sessions";
import { CATALOG_SEED } from "@/server/seed/catalog";
import { assertNotProduction, assertTestDatabaseName } from "../setup/guard";

/**
 * Wipe all app data (TRUNCATE skips the append-only row triggers by design),
 * only ever in a throwaway test database (tests/setup/guard.ts).
 */
export async function resetDb() {
  assertNotProduction();
  const { rows: current } = await db.execute<{ name: string }>(sql`select current_database() as name`);
  assertTestDatabaseName(current[0].name);
  // Every table in public, so one added by a later migration is wiped too.
  const { rows: tables } = await db.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public'`);
  await db.execute(sql`TRUNCATE ${sql.join(tables.map((t) => sql.identifier(t.name)), sql`, `)} RESTART IDENTITY CASCADE`);
  // The five bays the migration creates.
  await db.execute(sql`
    INSERT INTO bays (name, type, sort_order) VALUES
      ('Stanowisko 1', 'mechanical', 1), ('Stanowisko 2', 'mechanical', 2), ('Stanowisko 3', 'mechanical', 3),
      ('Stanowisko 4', 'mechanical', 4), ('Blacharnia', 'bodywork', 5)
  `);
  await db.execute(sql`DELETE FROM pgboss.job`);
  // The tests were written for the full process (diagnosis with R3, quality check with R4).
  // Since 1.2.0 both steps are off by default; tests of the simple flow delete this row.
  await db.execute(sql`INSERT INTO settings (key, value) VALUES ('workflow', '{"diagnosisStep":true,"qualityCheckStep":true}'::jsonb)`);
}

/** The default since 1.2.0 (owner feedback 15.12.2026): no diagnosis step, no quality check. */
export async function useSimpleFlow() {
  await db.execute(sql`DELETE FROM settings WHERE key = 'workflow'`);
}

export const TEST_PASSWORD = "correct horse battery staple";

let passwordHash: string | undefined;

export async function createStaff(opts: {
  email: string;
  role?: "employee" | "admin";
  capabilities?: string[];
  firstName?: string;
  withTotp?: boolean;
}) {
  passwordHash ??= await hashPassword(TEST_PASSWORD);
  const totp = opts.withTotp === false ? null : newTotpSecret();
  const [u] = await db
    .insert(users)
    .values({
      role: opts.role ?? "employee",
      status: "active",
      firstName: opts.firstName ?? "Test",
      lastName: "Pracownik",
      email: opts.email,
      capabilities: opts.capabilities ?? [],
      passwordHash,
      totpSecretEnc: totp?.sealed ?? null,
      totpEnabledAt: totp ? new Date() : null,
    })
    .returning();
  return u;
}

export async function createCustomerRow(opts: { phone: string; email?: string | null; firstName?: string; activated?: boolean }) {
  const [u] = await db
    .insert(users)
    .values({
      role: "customer",
      status: opts.activated === false ? "invited" : "active",
      firstName: opts.firstName ?? "Klient",
      lastName: "Testowy",
      phone: opts.phone,
      email: opts.email ?? null,
    })
    .returning();
  await db.insert(customerProfiles).values({
    userId: u.id,
    inviteStatus: opts.activated === false ? "sent" : "activated",
    activatedAt: opts.activated === false ? null : new Date(),
  });
  return u;
}

export async function totpFor(userId: string, at?: Date) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  return generate({ secret: decryptSecret(u.totpSecretEnc!), ...(at ? { epoch: Math.floor(at.getTime() / 1000) } : {}) });
}

export function actorFor(user: typeof users.$inferSelect, opts: { mfaAt?: Date | null } = {}): Actor {
  const sessionUser: SessionUser = {
    id: user.id,
    role: user.role,
    status: user.status,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone,
    photoUrl: user.photoUrl,
    capabilities: user.capabilities,
  };
  return { user: sessionUser, sessionId: "00000000-0000-0000-0000-000000000000", mfaAt: opts.mfaAt === undefined ? new Date() : opts.mfaAt, ip: "127.0.0.1", userAgent: "vitest" };
}

/** The latest message sent to an address (fake providers keep the body in the DB). */
export async function lastMessageTo(to: string) {
  const [m] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.to, to))
    .orderBy(desc(outboundMessages.createdAt))
    .limit(1);
  return m;
}

export function codeIn(body: string) {
  return body.match(/\b(\d{6})\b/)?.[1] ?? null;
}

export function linkIn(body: string) {
  return body.match(/(https?:\/\/\S+)/)?.[1] ?? null;
}

export const META = { ip: "127.0.0.1", userAgent: "vitest" };

/** Service categories (services.json) and the §5 catalogue, as `npm run db:seed` would. */
export async function seedCatalog() {
  const services = JSON.parse(readFileSync("docs/spec/data/services.json", "utf8")) as {
    categories: { id: string; name: string; items: { id: string; name: string; desc: string }[] }[];
  };
  for (const [i, c] of services.categories.entries()) {
    await db.insert(serviceCategories).values({ id: c.id, name: c.name, sortOrder: i, items: c.items }).onConflictDoNothing();
  }
  await db.insert(serviceActions).values(CATALOG_SEED).onConflictDoNothing();
  const rows = await db.select().from(serviceActions);
  return (name: string) => rows.find((r) => r.namePl === name)!;
}

/** Drizzle wraps driver errors; the PostgreSQL message is on `cause`. */
export async function dbErrorOf(promise: PromiseLike<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    const e = err as Error & { cause?: Error };
    return e.cause?.message ?? e.message;
  }
  throw new Error("Expected the query to fail");
}
