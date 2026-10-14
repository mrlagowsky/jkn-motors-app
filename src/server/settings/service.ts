import { eq } from "drizzle-orm";
import { recordAudit, type AuditContext } from "../audit/log";
import { db, type DbOrTx } from "../db/client";
import { settings } from "../db/schema";
import {
  settingsDefaults,
  settingsSchemas,
  type AllSettings,
  type Settings,
  type SettingsKey,
} from "./registry";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Stored values override defaults key by key; arrays and scalars replace. */
export function mergeDeep<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : override) as T;
  }
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = k in base ? mergeDeep((base as Record<string, unknown>)[k], v) : v;
  }
  return out as T;
}

export async function getSettings<K extends SettingsKey>(
  key: K,
  conn: DbOrTx = db,
): Promise<Settings<K>> {
  const [row] = await conn.select().from(settings).where(eq(settings.key, key)).limit(1);
  const merged = mergeDeep(settingsDefaults[key], row?.value);
  const parsed = settingsSchemas[key].safeParse(merged);
  if (!parsed.success) {
    console.error(`[settings] stored "${key}" is invalid, using defaults`, parsed.error.issues);
    return settingsDefaults[key];
  }
  return parsed.data as Settings<K>;
}

export async function getAllSettings(conn: DbOrTx = db): Promise<AllSettings> {
  const rows = await conn.select().from(settings);
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const out = {} as Record<SettingsKey, unknown>;
  for (const key of Object.keys(settingsSchemas) as SettingsKey[]) {
    const parsed = settingsSchemas[key].safeParse(mergeDeep(settingsDefaults[key], byKey.get(key)));
    out[key] = parsed.success ? parsed.data : settingsDefaults[key];
  }
  return out as AllSettings;
}

export class SettingsValidationError extends Error {
  constructor(public issues: { path: string; message: string }[]) {
    super("Invalid settings");
  }
}

/** Validate and store a whole settings section; the change is audited. */
export async function updateSettings<K extends SettingsKey>(
  key: K,
  value: unknown,
  ctx: AuditContext,
): Promise<Settings<K>> {
  const parsed = settingsSchemas[key].safeParse(value);
  if (!parsed.success) {
    throw new SettingsValidationError(
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return db.transaction(async (tx) => {
    const before = await getSettings(key, tx);
    await tx
      .insert(settings)
      .values({ key, value: parsed.data, createdBy: ctx.actorId })
      .onConflictDoUpdate({ target: settings.key, set: { value: parsed.data, updatedAt: new Date() } });
    await recordAudit(tx, ctx, {
      entity: "settings",
      entityId: key,
      action: "update",
      before,
      after: parsed.data,
    });
    return parsed.data as Settings<K>;
  });
}
