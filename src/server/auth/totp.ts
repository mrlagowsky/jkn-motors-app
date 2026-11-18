import { generateSecret, generateURI, verify } from "otplib";
import { decryptSecret, encryptSecret } from "./crypto";

const ISSUER = "JKN Motors";

export function newTotpSecret() {
  const secret = generateSecret();
  return { secret, sealed: encryptSecret(secret) };
}

export function totpUri(secret: string, label: string) {
  return generateURI({ issuer: ISSUER, label, secret });
}

/**
 * The stored secret in plain text, or null when it can't be decrypted: it was
 * sealed with another SESSION_SECRET (a restore or move with a new .env).
 */
export function openTotpSecret(sealedSecret: string): string | null {
  try {
    return decryptSecret(sealedSecret);
  } catch {
    console.error("[auth] TOTP secret cannot be decrypted with this SESSION_SECRET (was the database restored with another .env?)");
    return null;
  }
}

/**
 * Verify a staff TOTP code. Accepts one step of clock drift either way and
 * rejects any time step at or before `lastStep` (replay protection).
 * Returns the matched time step, or null (also for a secret that can't be
 * decrypted: the code is refused instead of a server error).
 */
export async function verifyTotp(
  sealedSecret: string,
  code: string,
  lastStep: number | null,
): Promise<number | null> {
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return null;
  const secret = openTotpSecret(sealedSecret);
  if (secret == null) return null;
  const result = await verify({
    secret,
    token,
    epochTolerance: 30,
    ...(lastStep != null ? { afterTimeStep: lastStep } : {}),
  });
  // The combined HOTP|TOTP result type: only TOTP results carry a time step.
  return result.valid && "timeStep" in result ? result.timeStep : null;
}
