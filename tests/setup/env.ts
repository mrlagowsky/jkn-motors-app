/**
 * Every test process talks to TEST_DATABASE_URL, never the dev database, and
 * only to a throwaway one, because the tests wipe it (tests/setup/guard.ts).
 * Runs before any app module is imported, so env() picks these values up.
 */
import { assertNotProduction, assertTestDatabase } from "./guard";

// Before .env is read and NODE_ENV is forced to "test" below.
assertNotProduction();
try {
  process.loadEnvFile(".env");
} catch {
  // CI sets variables directly.
}
if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is required for tests");
await assertTestDatabase(process.env.TEST_DATABASE_URL);
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
(process.env as Record<string, string>).NODE_ENV = "test";
process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123456789";
process.env.APP_URL = "http://localhost:3100";

export {};
