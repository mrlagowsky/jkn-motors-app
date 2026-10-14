/**
 * Bootstrap the first admin (the owner) on a fresh database.
 *   npm run admin:create -- --email kuba@example.pl --first Kuba [--last Nazwisko]
 * Sends the staff invite through the normal outbound queue (the worker must
 * run) and also prints the link, since no admin exists yet to resend it.
 */
import { eq } from "drizzle-orm";
import { recordAudit, SYSTEM } from "@/server/audit/log";
import { issueLinkToken } from "@/server/auth/tokens";
import { closeDb, db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { env } from "@/server/env";
import { stopProducer } from "@/server/jobs/boss";
import { normalizeEmail } from "@/lib/identity";
import { queueMessage } from "@/server/messaging/outbound";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = normalizeEmail(arg("email") ?? "");
  const firstName = arg("first")?.trim();
  if (!email || !firstName) throw new Error("Usage: npm run admin:create -- --email <email> --first <first name> [--last <last name>]");

  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) throw new Error(`A user with ${email} already exists`);

  const link = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ role: "admin", status: "invited", firstName, lastName: arg("last")?.trim() ?? "", email })
      .returning({ id: users.id });
    const { token } = await issueLinkToken(tx, user.id, "staff_invite", 7 * 24 * 60);
    const url = `${env().APP_URL.replace(/\/$/, "")}/zespol/zaproszenie?t=${encodeURIComponent(token)}`;
    await queueMessage({ userId: user.id, channel: "email", to: email, templateKey: "staff_invite", vars: { imię: firstName, link: url }, inInbox: false }, tx);
    await recordAudit(tx, SYSTEM, { entity: "employee", entityId: user.id, action: "bootstrap_admin", after: { email, firstName } });
    return url;
  });
  console.log(`✓ admin ${email} created (status: invited)`);
  console.log(`  Invite link (valid 7 days): ${link}`);
}

// The invite is queued through pg-boss, whose connection pool keeps Node
// alive; close it as well as the database pool, or the script never exits.
async function shutdown() {
  await stopProducer();
  await closeDb();
}

main()
  .then(shutdown)
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await shutdown();
    process.exit(1);
  });
