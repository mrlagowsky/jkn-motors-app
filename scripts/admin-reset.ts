/**
 * Recover a staff account from the server console when nobody can help in
 * Zespół: the only admin forgot the password, lost the phone with the
 * authenticator app, or lost the admin:create link.
 *   npm run admin:reset -- --email kuba@example.pl
 * Signs the person out everywhere and cancels pending links; the old password
 * and 2FA stop working; a deactivated account is restored. Prints a new
 * invite link (valid 7 days) to set the password and 2FA anew. Recorded in
 * the audit log as a system action. Works for employees too.
 */
import { closeDb } from "@/server/db/client";
import { isDomainError } from "@/server/errors";
import { stopProducer } from "@/server/jobs/boss";
import { recoverStaffAccess } from "@/server/staff/service";

const USAGE = "Usage: npm run admin:reset -- --email <staff e-mail>";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg("email")?.trim();
  if (!email) throw new Error(USAGE);

  let reset;
  try {
    reset = await recoverStaffAccess(email);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") {
      throw new Error(
        `No staff account with the e-mail ${email}. A new one is created with:\n  npm run admin:create -- --email ${email} --first <first name>`,
      );
    }
    if (isDomainError(err) && err.code === "validation") throw new Error(USAGE);
    throw err;
  }
  console.log(`✓ access reset: ${reset.name} <${reset.email}> (${reset.role})${reset.reactivated ? ", account reactivated" : ""}`);
  console.log("  Signed out everywhere; the old password and 2FA no longer work.");
  console.log(`  Invite link (valid 7 days): ${reset.url}`);
  console.log("  Open it on the person's own phone to set a new password and 2FA.");
}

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
