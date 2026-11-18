import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { QueryResultRow } from "pg";
import type { Db } from "../db/client";

/**
 * Which migrations this program ships (drizzle/meta/_journal.json) and which
 * ones a database has applied (drizzle.__drizzle_migrations): for db:migrate,
 * db:restore, db:backup and db:check.
 *
 * Drizzle's migrator only compares timestamps: it applies every journal entry
 * newer than the newest applied row and says nothing about the rest. It never
 * notices a database newer than the program (a backup from a later version
 * restored onto this one), a migration whose timestamp is older than one
 * already applied (skipped forever) or a released migration edited afterwards
 * (the edit never runs). compareMigrations() reports those.
 */

/** Anything with pg's query(): a Pool, a pooled client or a dedicated Client. */
export type Queryable = {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
};

/** Relative to the app folder, where every script and the worker run. */
export const MIGRATIONS_FOLDER = "drizzle";

export type JournalEntry = { idx: number; when: number; tag: string };

export function readJournal(folder = MIGRATIONS_FOLDER): JournalEntry[] {
  const journal = JSON.parse(readFileSync(path.join(folder, "meta", "_journal.json"), "utf8")) as { entries: JournalEntry[] };
  return journal.entries.map(({ idx, when, tag }) => ({ idx, when, tag }));
}

/**
 * The sha256 Drizzle stores for a migration file, for each line ending the
 * file may have had when it was applied (a Windows checkout turns LF into CRLF).
 */
export function migrationHashes(content: string): string[] {
  const lf = content.replace(/\r\n/g, "\n");
  return [...new Set([content, lf, lf.replace(/\n/g, "\r\n")])].map((v) => createHash("sha256").update(v).digest("hex"));
}

export type ShippedMigration = JournalEntry & { hashes: string[] };

export function shippedMigrations(folder = MIGRATIONS_FOLDER): ShippedMigration[] {
  return readJournal(folder).map((e) => {
    const file = path.join(folder, `${e.tag}.sql`);
    return { ...e, hashes: existsSync(file) ? migrationHashes(readFileSync(file, "utf8")) : [] };
  });
}

export type AppliedMigration = { hash: string; createdAt: number };

/** Rows of drizzle.__drizzle_migrations; none before the first migration. */
export async function appliedMigrations(conn: Queryable): Promise<AppliedMigration[]> {
  const { rows: table } = await conn.query<{ ok: boolean }>("select to_regclass('drizzle.__drizzle_migrations') is not null as ok");
  if (!table[0].ok) return [];
  const { rows } = await conn.query<{ hash: string; created_at: string }>(
    "select hash, created_at from drizzle.__drizzle_migrations where created_at is not null order by created_at, id",
  );
  return rows.map((r) => ({ hash: r.hash, createdAt: Number(r.created_at) }));
}

export type MigrationIssue = {
  code: "journal_order" | "database_newer" | "unknown_migration" | "skipped_migration" | "edited_migration";
  /** "error": db:migrate and db:restore stop before changing anything; "warning": printed. */
  level: "error" | "warning";
  detail: string;
};

export type MigrationStatus = {
  /** The newest migration this program ships. */
  latest: JournalEntry | null;
  /** The newest migration the database has applied, when this program ships it. */
  current: JournalEntry | null;
  /** created_at (= the journal's `when`) of the newest applied migration, known here or not. */
  currentWhen: number | null;
  /** Shipped migrations the database hasn't applied yet. */
  pending: JournalEntry[];
  issues: MigrationIssue[];
};

const strip = ({ idx, when, tag }: JournalEntry): JournalEntry => ({ idx, when, tag });
const isoOf = (when: number) => new Date(when).toISOString();
const NEEDS_NEWER_PROGRAM = "Install the program version the database comes from (or a newer one), then run this again.";

export function compareMigrations(shipped: ShippedMigration[], applied: AppliedMigration[]): MigrationStatus {
  const issues: MigrationIssue[] = [];
  for (let i = 1; i < shipped.length; i++) {
    if (shipped[i].when <= shipped[i - 1].when) {
      issues.push({
        code: "journal_order",
        level: "error",
        detail: `drizzle/meta/_journal.json: ${shipped[i].tag} is not newer than ${shipped[i - 1].tag}, so Drizzle would skip it. The program's migrations are broken (npm run db:check).`,
      });
    }
  }
  const latest = shipped.at(-1) ?? null;
  const byWhen = new Map(shipped.map((m) => [m.when, m]));
  for (const row of applied) {
    const known = byWhen.get(row.createdAt);
    if (!known) {
      issues.push(
        latest === null || row.createdAt > latest.when
          ? {
              code: "database_newer",
              level: "error",
              detail: `The database is newer than this program: it has a migration from ${isoOf(row.createdAt)}, and the newest one this version knows is ${latest?.tag ?? "none"}. ${NEEDS_NEWER_PROGRAM}`,
            }
          : {
              code: "unknown_migration",
              level: "error",
              detail: `The database has a migration from ${isoOf(row.createdAt)} that this version doesn't have: it was set up by a different version of the program. ${NEEDS_NEWER_PROGRAM}`,
            },
      );
    } else if (!known.hashes.includes(row.hash)) {
      issues.push({
        code: "edited_migration",
        level: "warning",
        detail: `drizzle/${known.tag}.sql was changed after this database applied it, so the change never runs here. A released migration must not be edited: put changes in a new one.`,
      });
    }
  }
  const appliedWhens = new Set(applied.map((r) => r.createdAt));
  const currentWhen = applied.length ? Math.max(...applied.map((r) => r.createdAt)) : null;
  const pending = shipped.filter((m) => !appliedWhens.has(m.when));
  for (const m of pending) {
    if (currentWhen !== null && m.when <= currentWhen) {
      issues.push({
        code: "skipped_migration",
        level: "error",
        detail: `drizzle/${m.tag}.sql has not been applied to this database and Drizzle would skip it forever: it is older than the newest migration the database has.`,
      });
    }
  }
  return {
    latest: latest && strip(latest),
    current: currentWhen === null ? null : (byWhen.has(currentWhen) ? strip(byWhen.get(currentWhen)!) : null),
    currentWhen,
    pending: pending.map(strip),
    issues,
  };
}

export async function migrationStatus(conn: Queryable, folder = MIGRATIONS_FOLDER): Promise<MigrationStatus> {
  return compareMigrations(shippedMigrations(folder), await appliedMigrations(conn));
}

export type DatabaseInfo = {
  name: string;
  encoding: string;
  /** libc collation (datcollate); with the ICU provider the ICU locale decides the order. */
  collate: string;
  /** "c" libc, "i" ICU, "b" builtin (PostgreSQL 17+). */
  localeProvider: string;
  icuLocale: string | null;
  serverVersion: string;
};

export async function databaseInfo(conn: Queryable): Promise<DatabaseInfo> {
  // to_jsonb(d): the locale columns differ between PostgreSQL versions.
  const { rows } = await conn.query<{
    name: string;
    encoding: string;
    collate: string;
    provider: string | null;
    icu_locale: string | null;
    server_version: string;
  }>(
    `select current_database() as name, current_setting('server_encoding') as encoding,
       current_setting('server_version') as server_version, d.datcollate as collate,
       to_jsonb(d) ->> 'datlocprovider' as provider,
       coalesce(to_jsonb(d) ->> 'daticulocale', to_jsonb(d) ->> 'datlocale') as icu_locale
     from pg_database d where d.datname = current_database()`,
  );
  const r = rows[0];
  return {
    name: r.name,
    encoding: r.encoding,
    collate: r.collate,
    localeProvider: r.provider ?? "c",
    icuLocale: r.icu_locale,
    serverVersion: r.server_version,
  };
}

/** The database can't hold the app's data (Polish letters, emoji typed on phones). */
export function encodingProblem(info: DatabaseInfo): string | null {
  if (info.encoding === "UTF8") return null;
  return [
    `The database "${info.name}" uses the ${info.encoding} encoding; JKN Motors needs UTF8 (Polish letters, emoji typed on phones).`,
    "Create it again as a PostgreSQL superuser (psql or pgAdmin), then run this command again:",
    `  CREATE DATABASE ${info.name} OWNER <app user> TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER icu ICU_LOCALE 'pl-PL';`,
  ].join("\n");
}

/** Text sorts in byte order: Ł, Ś, Ż come after Z in customer and staff lists. */
export function collationWarning(info: DatabaseInfo): string | null {
  if (info.localeProvider === "i") return null;
  if (!/^(C|POSIX|C\.UTF-?8)$/i.test(info.collate)) return null;
  return `The database "${info.name}" sorts text in byte order (collation ${info.collate}), so Polish names with Ł, Ś or Ż sort after Z. When convenient, move it to a database created with LOCALE_PROVIDER icu ICU_LOCALE 'pl-PL' (backup and restore).`;
}

export function describeLocale(info: DatabaseInfo): string {
  return info.localeProvider === "i" ? `ICU ${info.icuLocale ?? "?"}` : `${info.localeProvider === "b" ? "builtin" : "libc"} ${info.collate}`;
}

/**
 * Bring the schema up to this program's version. Refuses, before changing
 * anything, a database that doesn't fit: not UTF8, newer than the program, or
 * with migrations this program doesn't know.
 */
export async function runMigrations(
  drizzleDb: Db,
  conn: Queryable,
  log: (line: string) => void,
): Promise<{ applied: JournalEntry[]; status: MigrationStatus; info: DatabaseInfo }> {
  const info = await databaseInfo(conn);
  const encoding = encodingProblem(info);
  if (encoding) throw new Error(encoding);
  const collation = collationWarning(info);
  if (collation) log(`! ${collation}`);
  const before = await migrationStatus(conn);
  const errors = before.issues.filter((i) => i.level === "error");
  if (errors.length) throw new Error(errors.map((i) => i.detail).join("\n"));
  for (const warning of before.issues) log(`! ${warning.detail}`);
  await migrate(drizzleDb, { migrationsFolder: MIGRATIONS_FOLDER });
  const status = await migrationStatus(conn);
  const stillPending = status.pending.map((m) => m.tag);
  if (stillPending.length) throw new Error(`Migrations not applied: ${stillPending.join(", ")}`);
  return { applied: before.pending, status, info };
}
