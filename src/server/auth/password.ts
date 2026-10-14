import { createHash } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { env } from "../env";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

// OWASP 2024 baseline for argon2id. (2 = Algorithm.Argon2id; the enum is a
// const enum, which isolatedModules can't import.)
const ARGON2 = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/** Constant-ish work when the user does not exist, so timing doesn't reveal accounts. */
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(password: string) {
  dummyHash ??= hashPassword("jkn-dummy-password-for-timing");
  await verifyPassword(await dummyHash, password);
}

export type PasswordProblem = "too_short" | "too_long" | "breached";

/**
 * Staff password policy (spec §14): at least 12 characters and not found in
 * known breaches (Have I Been Pwned range API, k-anonymity: only the first 5
 * characters of the SHA-1 leave the server).
 */
export async function checkPasswordPolicy(password: string): Promise<PasswordProblem | null> {
  if (password.length < PASSWORD_MIN_LENGTH) return "too_short";
  if (password.length > PASSWORD_MAX_LENGTH) return "too_long";
  if (await isBreached(password)) return "breached";
  return null;
}

async function isBreached(password: string): Promise<boolean> {
  if (env().PASSWORD_BREACH_CHECK === "off" || env().NODE_ENV === "test") return false;
  const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "jkn-motors-app" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`HIBP ${res.status}`);
    const body = await res.text();
    return body.split("\n").some((line) => {
      const [hashSuffix, count] = line.trim().split(":");
      return hashSuffix === suffix && Number(count) > 0;
    });
  } catch (err) {
    // Fail open: an outage of the breach service must not lock staff out.
    console.warn("[password] breach check unavailable, allowing password", err);
    return false;
  }
}
