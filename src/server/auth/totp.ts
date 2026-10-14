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
 * Verify a staff TOTP code. Accepts one step of clock drift either way and
 * rejects any time step at or before `lastStep` (replay protection).
 * Returns the matched time step, or null.
 */
export async function verifyTotp(
  sealedSecret: string,
  code: string,
  lastStep: number | null,
): Promise<number | null> {
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return null;
  const result = await verify({
    secret: decryptSecret(sealedSecret),
    token,
    epochTolerance: 30,
    ...(lastStep != null ? { afterTimeStep: lastStep } : {}),
  });
  // The combined HOTP|TOTP result type: only TOTP results carry a time step.
  return result.valid && "timeStep" in result ? result.timeStep : null;
}
