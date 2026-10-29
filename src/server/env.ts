import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  SMS_PROVIDER: z.enum(["fake"]).default("fake"),
  EMAIL_PROVIDER: z.enum(["fake"]).default("fake"),
  PUSH_PROVIDER: z.enum(["fake", "webpush"]).default("fake"),
  /** Web push (VAPID). Generate with: npx web-push generate-vapid-keys */
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default("mailto:biuro@jknmotors.pl"),
  PASSWORD_BREACH_CHECK: z.enum(["on", "off"]).default("on"),
  /** Private media storage on disk (dev / single host). */
  STORAGE_DIR: z.string().default("./storage"),
  /** Optional path to ffmpeg; without it videos are kept as uploaded (no HLS). */
  FFMPEG_PATH: z.string().optional(),
  /**
   * "on" for a demo installation: the staff outbox of fake-sent messages
   * (sign-in codes, invites) stays available in a production build. Never in a live system.
   */
  DEMO_MODE: z.enum(["on", "off"]).default("off"),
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

export const isProduction = () => env().NODE_ENV === "production";

/**
 * The outbox of messages the fake providers "sent": always in development,
 * in a production build only for a demo with fake SMS and e-mail.
 */
export const outboxEnabled = () =>
  !isProduction() || (env().DEMO_MODE === "on" && env().SMS_PROVIDER === "fake" && env().EMAIL_PROVIDER === "fake");
