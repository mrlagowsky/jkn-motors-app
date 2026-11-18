/**
 * The tests wipe their database (TRUNCATE, which also skips the append-only
 * triggers on consents and audit_log). Refuse anything but a throwaway test
 * database: its name must end in "_test" (or "_test_<n>" for parallel runs),
 * and never on a server whose .env or environment says NODE_ENV=production.
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Client } from "pg";

export function isTestDatabaseName(name: string): boolean {
  return /_test(_\d+)?$/.test(name);
}

/** Why this looks like a production install, or null. */
export function productionMarker(shellEnv: string | undefined = process.env.NODE_ENV, dotEnv = readDotEnv()): string | null {
  if (shellEnv === "production") return "NODE_ENV=production is set";
  if (dotEnv?.NODE_ENV === "production") return ".env sets NODE_ENV=production";
  return null;
}

function readDotEnv() {
  try {
    return parseEnv(readFileSync(".env", "utf8"));
  } catch {
    return null; // no .env (CI)
  }
}

export function assertNotProduction() {
  const marker = productionMarker();
  if (marker) {
    throw new Error(`Refusing to run the tests: ${marker}. The tests wipe their database; run them on a development computer, never on the workshop server.`);
  }
}

export function assertTestDatabaseName(name: string) {
  if (!isTestDatabaseName(name)) {
    throw new Error(`Refusing to wipe the database "${name}": the tests only run on a database whose name ends in "_test" (e.g. jkn_test). Check TEST_DATABASE_URL.`);
  }
}

/** Ask the server which database the URL really reaches (a URL can point anywhere). */
export async function assertTestDatabase(url: string | undefined) {
  if (!url) throw new Error("TEST_DATABASE_URL is required for tests");
  assertNotProduction();
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ name: string }>("select current_database() as name");
    assertTestDatabaseName(rows[0].name);
  } finally {
    await client.end();
  }
}
