/**
 * Development helper: print the current TOTP code for a seeded staff account,
 * so local testing doesn't need an authenticator app.
 *   npm run dev:totp -- kuba@demo.jkn.test
 * Refuses to run in production.
 */
import { eq } from "drizzle-orm";
import { generate } from "otplib";
import { decryptSecret } from "@/server/auth/crypto";
import { closeDb, db } from "@/server/db/client";
import { users } from "@/server/db/schema";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("dev:totp is disabled in production");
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
