/**
 * Bootstrap the first admin (the owner) on a fresh database, or another staff
 * account, from the server console:
 *   npm run admin:create -- --email kuba@example.pl --first Kuba [--last Nazwisko] [--role admin|employee]
 * Prints the invite link (valid 7 days), since nobody may be able to sign in
 * yet to show it in Zespół, and also e-mails it when e-mail is configured
 * (the worker must run). An employee gets the default capabilities.
 * An existing e-mail is refused: give a staff member a new password and 2FA
 * with `npm run admin:reset -- --email <e-mail>` instead.
 */
import { closeDb } from "@/server/db/client";
import { isDomainError } from "@/server/errors";
import { stopProducer } from "@/server/jobs/boss";
import { bootstrapStaff } from "@/server/staff/service";

const USAGE =
  "Usage: npm run admin:create -- --email <email> --first <first name> [--last <last name>] [--role admin|employee]";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg("email")?.trim() ?? "";
  const firstName = arg("first")?.trim() ?? "";
  const role = arg("role") ?? "admin";
  if (!email || !firstName || (role !== "admin" && role !== "employee")) throw new Error(USAGE);

  let invite;
  try {
    invite = await bootstrapStaff({ email, firstName, lastName: arg("last"), role });
  } catch (err) {
    if (isDomainError(err) && err.code === "duplicate_email") {
      throw new Error(
        err.details?.role === "customer"
          ? `${email} belongs to a customer account; a staff account needs its own e-mail address.`
          : `A staff account with ${email} already exists. To set a new password and 2FA for it, run:\n  npm run admin:reset -- --email ${email}`,
      );
    }
    if (isDomainError(err) && err.code === "validation") throw new Error(USAGE);
    throw err;
  }
  console.log(`✓ ${role} ${invite.email} created (status: invited)`);
  console.log(`  Invite link (valid 7 days): ${invite.url}`);
  console.log(
    invite.emailSent
      ? `  The same link goes to ${invite.email} by e-mail (sent by the worker).`
      : "  E-mail is not configured: open the link on the person's own phone or hand it over yourself.",
  );
}

// The invite e-mail is queued through pg-boss, whose connection pool keeps
// Node alive; close it as well as the database pool, or the script never exits.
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
