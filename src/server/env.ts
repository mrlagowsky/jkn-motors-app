import { isAbsolute } from "node:path";
import { z } from "zod";

const onOff = z.enum(["on", "off"]);

/**
 * NEXT_SERVER_ACTIONS_ENCRYPTION_KEY as Next.js reads it (atob, then an AES
 * key): standard base64, not base64url, of 16, 24 or 32 bytes. The Windows
 * scripts check the same (Test-JknActionsKey in scripts/windows/lib/common.ps1).
 */
export function isServerActionsKey(value: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  if (value.includes("=") && value.length % 4 !== 0) return false;
  if (value.replace(/=+$/, "").length % 4 === 1) return false;
  return [16, 24, 32].includes(Buffer.from(value, "base64").length);
}

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().url(),
    SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
    /**
     * Optional. Next.js reads it at `next build` (the server actions' ids are
     * derived from it and it is embedded in the build) and at runtime, so forms
     * opened before an update keep working after it. Without it every build
     * gets its own key. Empty counts as unset (as in Next.js). The Windows
     * setup/update scripts add one to .env when it is missing.
     */
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: z
      .string()
      .optional()
      .refine(
        (v) => v === undefined || v === "" || isServerActionsKey(v),
        "must be standard base64 of 16, 24 or 32 bytes (generate one: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\")",
      ),
    APP_URL: z.string().url().default("http://localhost:3000"),
    /**
     * What sits in front of the app and sets the client address
     * (src/server/auth/client-ip.ts): "cloudflare" (Cloudflare Tunnel:
     * CF-Connecting-IP), "proxy" (a reverse proxy on this machine that
     * appends X-Forwarded-For, e.g. Caddy), "none" (nothing; no client IP).
     */
    TRUSTED_PROXY: z.enum(["none", "proxy", "cloudflare"]).default("proxy"),
    SMS_PROVIDER: z.enum(["fake", "smsapi"]).default("fake"),
    /** SMSAPI.pl OAuth token (SMSAPI panel → API → Tokeny API). */
    SMSAPI_TOKEN: z.string().optional(),
    /** "on": SMSAPI validates messages without sending or charging (test=1). */
    SMSAPI_TEST: onOff.default("off"),
    SMSAPI_URL: z.string().url().default("https://api.smsapi.pl/sms.do"),
    EMAIL_PROVIDER: z.enum(["fake", "smtp"]).default("fake"),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    /** "on" for implicit TLS (usually port 465); "off" upgrades with STARTTLS (587). */
    SMTP_SECURE: onOff.default("off"),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    /** Sender, e.g. "JKN Motors <biuro@jknmotors.pl>" [BRAK: the owner's mailbox]. */
    EMAIL_FROM: z.string().optional(),
    EMAIL_REPLY_TO: z.string().optional(),
    PUSH_PROVIDER: z.enum(["fake", "webpush"]).default("fake"),
    /** Web push (VAPID). Generate with: npx web-push generate-vapid-keys */
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().default("mailto:biuro@jknmotors.pl"),
    PASSWORD_BREACH_CHECK: onOff.default("on"),
    /** Private media storage on disk. Live installs: an absolute path outside the app folder. */
    STORAGE_DIR: z.string().default("./storage"),
    /** Optional path to ffmpeg; without it videos are kept as uploaded (no HLS). */
    FFMPEG_PATH: z.string().optional(),
    /** Backups (npm run db:backup and the worker's daily run). Live installs: an absolute path. */
    BACKUP_DIR: z.string().default("./backups"),
    /** How many backup files to keep in BACKUP_DIR; older ones are deleted after a good backup. */
    BACKUP_KEEP: z.coerce.number().int().min(1).default(14),
    /** Daily automatic backup by the worker, Europe/Warsaw "HH:MM", or "off". */
    BACKUP_DAILY_AT: z
      .string()
      .regex(/^(([01]\d|2[0-3]):[0-5]\d|off)$/, 'BACKUP_DAILY_AT must be "HH:MM" or "off"')
      .default("02:30"),
    /** Folder with pg_dump / pg_restore when they aren't on PATH, e.g. C:\Program Files\PostgreSQL\16\bin. */
    PG_BIN_DIR: z.string().optional(),
    /** Address and port `npm run serve` starts the web server on (behind the HTTPS proxy or tunnel). */
    BIND_HOST: z.string().default("127.0.0.1"),
    PORT: z.coerce.number().int().positive().default(3000),
    /**
     * The port `npm run serve` starts the web server (next start) on, behind its
     * front proxy on PORT; always bound to 127.0.0.1. The supervisor refuses to
     * start the app while it equals PORT (not checked here: next start sets
     * PORT to this value inside the web server's own process).
     */
    WEB_INTERNAL_PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
    /**
     * "on" for a demo installation: the staff outbox of fake-sent messages
     * (sign-in codes, invites) stays available in a production build. Never in a live system.
     */
    DEMO_MODE: onOff.default("off"),
  })
  .superRefine((e, ctx) => {
    if (e.EMAIL_PROVIDER === "smtp") {
      if (!e.SMTP_HOST) ctx.addIssue({ code: "custom", path: ["SMTP_HOST"], message: "required when EMAIL_PROVIDER=smtp" });
      if (!e.EMAIL_FROM) ctx.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: "required when EMAIL_PROVIDER=smtp" });
    }
    if (e.SMS_PROVIDER === "smsapi" && !e.SMSAPI_TOKEN) {
      ctx.addIssue({ code: "custom", path: ["SMSAPI_TOKEN"], message: "required when SMS_PROVIDER=smsapi" });
    }
  });

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Validated environment. Read lazily so build steps that never touch the server don't need secrets. */
export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`Invalid environment: ${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Forget the validated values: the next env() reads process.env again (npm run serve re-reads .env before every start). */
export function resetEnvCache() {
  cached = undefined;
}

export const isProduction = () => env().NODE_ENV === "production";

/**
 * A live system: a production build serving real customers (not a demo).
 * Set NODE_ENV=production in the server's .env so the worker and the
 * scripts agree with the web server.
 */
export const isLive = () => isProduction() && env().DEMO_MODE !== "on";

/**
 * The outbox of messages the fake providers "sent": always in development,
 * in a production build only for a demo with fake SMS and e-mail.
 */
export const outboxEnabled = () =>
  !isProduction() || (env().DEMO_MODE === "on" && env().SMS_PROVIDER === "fake" && env().EMAIL_PROVIDER === "fake");

export type ConfigProblem = {
  code:
    | "app_url_not_https"
    | "app_url_localhost"
    | "storage_dir_relative"
    | "backup_dir_relative"
    | "test_database_configured"
    | "sms_not_configured"
    | "email_not_configured"
    | "push_not_configured";
  /** "error": unsafe or broken for real users; "warning": a feature is off. */
  level: "error" | "warning";
  /** English, for logs. The admin screen shows its own Polish text per code. */
  detail: string;
};

/** What a live install still lacks (empty outside a live system). */
export function configProblems(): ConfigProblem[] {
  if (!isLive()) return [];
  const e = env();
  const out: ConfigProblem[] = [];
  const url = new URL(e.APP_URL);
  if (url.protocol !== "https:") {
    out.push({ code: "app_url_not_https", level: "error", detail: "APP_URL must be the public https:// address of the app" });
  }
  if (["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname)) {
    out.push({ code: "app_url_localhost", level: "error", detail: "APP_URL points to this computer; links in messages won't open on phones" });
  }
  if (process.env.TEST_DATABASE_URL) {
    out.push({ code: "test_database_configured", level: "error", detail: "TEST_DATABASE_URL is set: running the tests here would wipe that database" });
  }
  if (!isAbsolute(e.STORAGE_DIR)) {
    out.push({ code: "storage_dir_relative", level: "warning", detail: "STORAGE_DIR is relative; use an absolute path outside the app folder" });
  }
  if (!isAbsolute(e.BACKUP_DIR)) {
    out.push({ code: "backup_dir_relative", level: "warning", detail: "BACKUP_DIR is relative; use an absolute path outside the app folder" });
  }
  if (e.SMS_PROVIDER === "fake") out.push({ code: "sms_not_configured", level: "warning", detail: "SMS_PROVIDER=fake: no SMS leaves the server" });
  if (e.EMAIL_PROVIDER === "fake") out.push({ code: "email_not_configured", level: "warning", detail: "EMAIL_PROVIDER=fake: no e-mail leaves the server" });
  if (e.PUSH_PROVIDER !== "webpush" || !e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY) {
    out.push({ code: "push_not_configured", level: "warning", detail: "web push is not configured (PUSH_PROVIDER=webpush and VAPID keys)" });
  }
  return out;
}
