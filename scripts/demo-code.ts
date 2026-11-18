/**
 * Demo helper: the code a tester needs to sign in.
 *   npm run demo:code -- kuba@demo.jkn.test     staff: current 2FA (TOTP) code
 *   npm run demo:code -- 600000101              customer: latest sign-in code "sent" by the fake SMS/e-mail provider
 * Refuses on a live installation (see liveInstall); demo installations set DEMO_MODE=on.
 */
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { generate } from "otplib";
import { decryptSecret } from "@/server/auth/crypto";
import { closeDb, db } from "@/server/db/client";
import { outboundMessages, users } from "@/server/db/schema";
import { env, isLive } from "@/server/env";

/**
 * NODE_ENV=production without DEMO_MODE=on, or a public https address in
 * case the server's .env lacks NODE_ENV: real customers' sign-in codes and
 * staff 2FA codes must not be one command away there.
 */
function liveInstall() {
  const e = env();
  if (e.DEMO_MODE === "on") return false;
  const url = new URL(e.APP_URL);
  return isLive() || (url.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}

function phoneOf(input: string) {
  const digits = input.replace(/\D/g, "");
  if (digits.length === 9) return `+48${digits}`;
  if (digits.length === 11 && digits.startsWith("48")) return `+${digits}`;
  return null;
}

async function main() {
  if (liveInstall()) throw new Error("demo:code is for demo installations only (DEMO_MODE=on)");
  const arg = process.argv[2]?.trim().toLowerCase();
  if (!arg) throw new Error("Usage: npm run demo:code -- <staff e-mail | customer e-mail or phone>");
  const phone = phoneOf(arg);
  const [user] = await db
    .select()
    .from(users)
    .where(arg.includes("@") ? eq(users.email, arg) : eq(users.phone, phone ?? arg))
    .limit(1);
  if (!user) throw new Error(`No account for ${arg}`);

  if (user.role !== "customer") {
    if (!user.totpSecretEnc) throw new Error(`${arg} has not set up 2FA yet`);
    const code = await generate({ secret: decryptSecret(user.totpSecretEnc) });
    const left = 30 - (Math.floor(Date.now() / 1000) % 30);
    console.log(`2FA code for ${user.firstName}: ${code}  (valid ~${left}s)`);
    return;
  }
  const to = [user.email, user.phone].filter((x): x is string => !!x);
  const [m] = await db
    .select()
    .from(outboundMessages)
    .where(and(eq(outboundMessages.templateKey, "sign_in_code"), or(eq(outboundMessages.userId, user.id), inArray(outboundMessages.to, to))))
    .orderBy(desc(outboundMessages.createdAt))
    .limit(1);
  const code = m?.bodyRendered.match(/\b(\d{6})\b/)?.[1];
  if (!m || !code) throw new Error(`No sign-in code sent to ${arg} yet — tap "Wyślij kod" on the sign-in screen first`);
  const minutes = Math.round((Date.now() - m.createdAt.getTime()) / 60_000);
  console.log(`Sign-in code for ${user.firstName}: ${code}  (sent ${minutes} min ago, valid 10 min)`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
