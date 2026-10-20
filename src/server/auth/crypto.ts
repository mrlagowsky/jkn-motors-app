import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { env } from "../env";

type KeyPurpose = "token-mac" | "totp-enc" | "media-url";

const keyCache = new Map<KeyPurpose, Buffer>();

/** Purpose-separated keys derived from SESSION_SECRET (HKDF-SHA256). */
function key(purpose: KeyPurpose): Buffer {
  let k = keyCache.get(purpose);
  if (!k) {
    k = Buffer.from(hkdfSync("sha256", env().SESSION_SECRET, "jkn-motors", purpose, 32));
    keyCache.set(purpose, k);
  }
  return k;
}

/** 256-bit random token, URL-safe. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** 6-digit numeric code from a CSPRNG. */
export function randomCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * Keyed hash for tokens and codes stored in the database. A leaked table can't
 * be brute-forced (even 6-digit codes) without the server secret.
 */
export function hashToken(token: string): string {
  return createHmac("sha256", key("token-mac")).update(token).digest("base64url");
}

/** Short MAC for signed media URLs. */
export function mediaUrlMac(value: string): string {
  return createHmac("sha256", key("media-url")).update(value).digest("base64url").slice(0, 32);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** AES-256-GCM. Output: iv.tag.ciphertext (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("totp-enc"), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString("base64url")).join(".");
}

export function decryptSecret(sealed: string): string {
  const [iv, tag, ct] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !ct) throw new Error("Malformed secret");
  const decipher = createDecipheriv("aes-256-gcm", key("totp-enc"), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}
