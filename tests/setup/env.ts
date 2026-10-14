/**
 * Every test process talks to TEST_DATABASE_URL, never the dev database.
 * Runs before any app module is imported, so env() picks these values up.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // CI sets variables directly.
}
if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is required for tests");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
(process.env as Record<string, string>).NODE_ENV = "test";
process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123456789";
process.env.APP_URL = "http://localhost:3100";

export {};
