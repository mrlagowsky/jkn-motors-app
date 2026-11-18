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

type Path = string[];

function getAt(obj: unknown, path: Path): unknown {
  return path.reduce<unknown>((acc, k) => (isPlainObject(acc) ? acc[k] : undefined), obj);
}

function hasAt(obj: unknown, path: Path): boolean {
  const parent = getAt(obj, path.slice(0, -1));
  return isPlainObject(parent) && path[path.length - 1] in parent;
}

function setAt(obj: Record<string, unknown>, path: Path, value: unknown) {
  let cur = obj;
  for (const k of path.slice(0, -1)) {
    if (!isPlainObject(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[path[path.length - 1]] = value;
}

/** The fields of a settings tree: every value that isn't a nested object (a list is one field). */
export function leafPaths(obj: unknown, prefix: Path = []): Path[] {
  if (!isPlainObject(obj)) return prefix.length > 0 ? [prefix] : [];
  return Object.entries(obj).flatMap(([k, v]) => leafPaths(v, [...prefix, k]));
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A validation issue's path as a settings field: an item of a list stands for the whole list. */
function fieldOf(path: readonly PropertyKey[]): Path {
  const firstIndex = path.findIndex((k) => typeof k !== "string");
  return (firstIndex === -1 ? path : path.slice(0, firstIndex)) as Path;
}

export type ResolvedSettings<K extends SettingsKey> = {
  value: Settings<K>;
  /** Stored fields that failed validation and use their default instead, e.g. "address.postalCode". */
  invalid: string[];
};

/**
 * A stored section over the defaults, validated field by field: a stored
 * value that no longer passes (say a later release tightened its rule) falls
 * back to its own default, and every other stored value stays. Only a
 * section that can't be repaired that way (not an object at all) falls back
 * as a whole.
 */
export function resolveSettings<K extends SettingsKey>(key: K, stored: unknown): ResolvedSettings<K> {
  const schema = settingsSchemas[key];
  const defaults = settingsDefaults[key];
  const invalid = new Set<string>();
  let candidate: unknown = mergeDeep(defaults, stored);
  for (let round = 0; round < 3; round++) {
    const parsed = schema.safeParse(candidate);
    if (parsed.success) return { value: parsed.data as Settings<K>, invalid: [...invalid] };
    if (!isPlainObject(candidate)) break;
    const repaired = structuredClone(candidate);
    const paths = parsed.error.issues.map((i) => fieldOf(i.path));
    if (paths.some((p) => p.length === 0)) break;
    for (const path of paths) {
      invalid.add(path.join("."));
      setAt(repaired, path, structuredClone(getAt(defaults, path)));
    }
    candidate = repaired;
  }
  return { value: structuredClone(defaults), invalid: leafPaths(defaults).map((p) => p.join(".")) };
}

/** Each distinct problem is logged once per process, not on every read. */
const reported = new Set<string>();

function reportInvalid(key: SettingsKey, invalid: string[]) {
  if (invalid.length === 0) return;
  const id = `${key}:${invalid.join(",")}`;
  if (reported.has(id)) return;
  reported.add(id);
  console.error(`[settings] stored "${key}" has invalid values; using the defaults for: ${invalid.join(", ")}`);
}

export async function getSettings<K extends SettingsKey>(
  key: K,
  conn: DbOrTx = db,
): Promise<Settings<K>> {
  const [row] = await conn.select().from(settings).where(eq(settings.key, key)).limit(1);
  const resolved = resolveSettings(key, row?.value);
  reportInvalid(key, resolved.invalid);
  return resolved.value;
}

export type SettingsOverview = {
  values: AllSettings;
  /** Sections with stored values that failed validation, and the fields now on their defaults. */
  invalid: Partial<Record<SettingsKey, string[]>>;
};

/** Every section for the admin screen, with any stored field that fell back to its default. */
export async function getSettingsOverview(conn: DbOrTx = db): Promise<SettingsOverview> {
  const rows = await conn.select().from(settings);
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const values = {} as Record<SettingsKey, unknown>;
  const invalid: Partial<Record<SettingsKey, string[]>> = {};
  for (const key of Object.keys(settingsSchemas) as SettingsKey[]) {
    const resolved = resolveSettings(key, byKey.get(key));
    values[key] = resolved.value;
    if (resolved.invalid.length > 0) {
      invalid[key] = resolved.invalid;
      reportInvalid(key, resolved.invalid);
    }
  }
  return { values: values as AllSettings, invalid };
}

export async function getAllSettings(conn: DbOrTx = db): Promise<AllSettings> {
  return (await getSettingsOverview(conn)).values;
}

export class SettingsValidationError extends Error {
  constructor(public issues: { path: string; message: string }[]) {
    super("Invalid settings");
  }
}

/**
 * The part of a section to store: each field an admin set before (and still
 * valid) or changed in this save. A field nobody touched isn't stored, so it
 * keeps following registry.ts; rows written before 1.0 hold every field and
 * keep them all.
 */
export function settingsToStore(next: unknown, before: unknown, stored: unknown, invalid: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of leafPaths(next)) {
    const id = path.join(".");
    const setBefore = hasAt(stored, path) && !invalid.some((p) => id === p || id.startsWith(`${p}.`));
    const value = getAt(next, path);
    if (setBefore || !sameValue(value, getAt(before, path))) setAt(out, path, value);
  }
  return out;
}

/**
 * Validate and store a whole settings section (the form sends every field);
 * only what an admin set is kept (settingsToStore). The change is audited.
 */
export async function updateSettings<K extends SettingsKey>(
  key: K,
  value: unknown,
  ctx: AuditContext,
): Promise<Settings<K>> {
  const parsed = settingsSchemas[key].safeParse(value);
  if (!parsed.success) {
    throw new SettingsValidationError(
      parsed.error.issues.map((i) => ({ path: fieldOf(i.path).join("."), message: i.message })),
    );
  }
  const next = parsed.data as Settings<K>;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(settings).where(eq(settings.key, key)).for("update").limit(1);
    const before = resolveSettings(key, row?.value);
    const stored = settingsToStore(next, before.value, row?.value, before.invalid);
    await tx
      .insert(settings)
      .values({ key, value: stored, createdBy: ctx.actorId })
      .onConflictDoUpdate({ target: settings.key, set: { value: stored, updatedAt: new Date() } });
    await recordAudit(tx, ctx, {
      entity: "settings",
      entityId: key,
      action: "update",
      before: before.value,
      after: next,
    });
    return next;
  });
}
