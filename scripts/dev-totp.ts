/**
 * Development helper: print the current TOTP code for a seeded staff account,
 * so local testing doesn't need an authenticator app.
 *   npm run dev:totp -- kuba@demo.jkn.test
 * Refuses on a live installation (see liveInstall); demo installations set DEMO_MODE=on.
 */
import { eq } from "drizzle-orm";
import { generate } from "otplib";
import { decryptSecret } from "@/server/auth/crypto";
import { closeDb, db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { env, isLive } from "@/server/env";

/**
 * NODE_ENV=production without DEMO_MODE=on, or a public https address in
 * case the server's .env lacks NODE_ENV: anyone's 2FA code must not be one
 * command away there.
 */
function liveInstall() {
  const e = env();
  if (e.DEMO_MODE === "on") return false;
  const url = new URL(e.APP_URL);
  return isLive() || (url.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}

async function main() {
  if (liveInstall()) throw new Error("dev:totp is disabled on a live installation (NODE_ENV=production or a public https APP_URL, DEMO_MODE off)");
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error("Usage: npm run dev:totp -- <staff email>");
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user?.totpSecretEnc) throw new Error(`${email} has no TOTP secret`);
  const code = await generate({ secret: decryptSecret(user.totpSecretEnc) });
  const left = 30 - (Math.floor(Date.now() / 1000) % 30);
  console.log(`${code}  (valid ~${left}s)`);
  await closeDb();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await closeDb();
  process.exit(1);
});
