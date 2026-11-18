import { createHmac, hkdfSync, randomUUID } from "node:crypto";
import { desc, isNotNull, sql } from "drizzle-orm";
import { recordAudit, SYSTEM } from "../audit/log";
import { decryptSecret, safeEqual } from "../auth/crypto";
import { db, type DbOrTx } from "../db/client";
import { systemState, users } from "../db/schema";
import { env } from "../env";
import { getSystemState, setSystemState, type InstallationState } from "./state";

/**
 * Which SESSION_SECRET a database belongs to. Every key the app uses (sign-in
 * tokens, staff 2FA secrets, links in messages, media URLs) is derived from
 * SESSION_SECRET (src/server/auth/crypto.ts), and nothing else in the database
 * says which secret wrote it: after a restore or a move with a new secret the
 * app would start without a warning and lock every employee out at 2FA. So the
 * first `npm run db:migrate` stores a fingerprint of the secret (never the
 * secret) in system_state "installation", and checkKey() compares it with the
 * secret of the running process.
 */

const FINGERPRINT_INPUT = "jkn-motors/key-check/v1";

/** 22 characters of an HMAC under a key derived from SESSION_SECRET for this purpose only. */
export function keyFingerprint(): string {
  const key = Buffer.from(hkdfSync("sha256", env().SESSION_SECRET, "jkn-motors", "key-check", 32));
  return createHmac("sha256", key).update(FINGERPRINT_INPUT).digest("base64url").slice(0, 22);
}

async function tableExists(conn: DbOrTx, table: string): Promise<boolean> {
  const { rows } = await conn.execute<{ ok: boolean }>(sql`select to_regclass(${`public.${table}`}) is not null as ok`);
  return rows[0].ok;
}

/** "missing": no installation record yet (a new database, or one from before version 1.0.0). */
export async function checkKey(conn: DbOrTx = db): Promise<"ok" | "missing" | "mismatch"> {
  if (!(await tableExists(conn, "system_state"))) return "missing";
  const installation = await getSystemState("installation", conn);
  if (!installation) return "missing";
  return safeEqual(installation.keyCheck, keyFingerprint()) ? "ok" : "mismatch";
}

/**
 * Staff 2FA secrets are sealed with AES-GCM under a key from SESSION_SECRET, so
 * a wrong secret fails to open them instead of returning garbage: the one thing
 * in an older database that proves which secret wrote it.
 */
export async function checkStaffSecrets(conn: DbOrTx = db): Promise<"none" | "ok" | "mismatch"> {
  if (!(await tableExists(conn, "users"))) return "none";
  const rows = await conn
    .select({ sealed: users.totpSecretEnc })
    .from(users)
    .where(isNotNull(users.totpSecretEnc))
    .orderBy(desc(users.updatedAt))
    .limit(5);
  if (rows.length === 0) return "none";
  for (const { sealed } of rows) {
    try {
      decryptSecret(sealed!);
      return "ok";
    } catch {
      // Try the next one: a single damaged value doesn't decide it.
    }
  }
  return "mismatch";
}

function mismatchError(detail: string) {
  return new Error(
    `SESSION_SECRET does not match this database: ${detail}. ` +
      "Put back the SESSION_SECRET this installation was set up with (the copy kept with the owner's passwords). " +
      "With a different one every employee is locked out at the 2FA step, everyone is signed out and every link already sent by SMS or e-mail stops working.",
  );
}

/**
 * Throws, naming SESSION_SECRET, when this process's secret is not the one the
 * database was set up with. "missing": no installation record yet, and nothing
 * in the database contradicts the secret.
 */
export async function verifyKey(conn: DbOrTx = db): Promise<"ok" | "missing"> {
  const state = await checkKey(conn);
  if (state === "mismatch") {
    const installation = (await getSystemState("installation", conn))!;
    throw mismatchError(
      `it was set up with another one (key check ${installation.keyCheck.slice(0, 6)}…, this one gives ${keyFingerprint().slice(0, 6)}…)`,
    );
  }
  if (state === "missing" && (await checkStaffSecrets(conn)) === "mismatch") {
    throw mismatchError("the staff 2FA secrets stored in it can't be decrypted with this SESSION_SECRET");
  }
  return state;
}

/**
 * Record which SESSION_SECRET this database belongs to (the first
 * `npm run db:migrate`), or confirm it. Throws on a mismatch.
 */
export async function ensureKeyCheck(conn: DbOrTx = db): Promise<"created" | "ok"> {
  if ((await verifyKey(conn)) === "ok") return "ok";
  const value: InstallationState = { id: randomUUID(), createdAt: new Date().toISOString(), keyCheck: keyFingerprint() };
  // Another process may record it at the same moment: the first one stays.
  await conn.insert(systemState).values({ key: "installation", value }).onConflictDoNothing();
  await verifyKey(conn);
  return "created";
}

/**
 * A deliberate switch to another SESSION_SECRET (`npm run db:restore --
 * --force-key`): store the new fingerprint and keep the installation id.
 * Audited as a system action.
 */
export async function replaceKeyCheck(reason: string): Promise<InstallationState> {
  return db.transaction(async (tx) => {
    const before = await getSystemState("installation", tx);
    const after: InstallationState = {
      id: before?.id ?? randomUUID(),
      createdAt: before?.createdAt ?? new Date().toISOString(),
      keyCheck: keyFingerprint(),
    };
    await setSystemState("installation", after, tx);
    await recordAudit(tx, SYSTEM, {
      entity: "installation",
      entityId: after.id,
      action: "key_check_replaced",
      before: before ? { keyCheck: before.keyCheck } : null,
      after: { keyCheck: after.keyCheck },
      reason,
    });
    return after;
  });
}
