import { describe, expect, it } from "vitest";
import { getTableName, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/server/db/schema";
import { PERSONAL_DATA } from "@/server/rodo/personal-data";

const tables = (Object.values(schema) as unknown[]).filter((v): v is PgTable => is(v, PgTable));

/** Tables that point at a customer: users, and everything referencing a table already in the set. */
function personalTables() {
  const found = new Set(["users"]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tables) {
      const name = getTableName(t);
      if (found.has(name)) continue;
      const refs = getTableConfig(t).foreignKeys.map((fk) => getTableName(fk.reference().foreignTable));
      if (refs.some((r) => found.has(r))) {
        found.add(name);
        grew = true;
      }
    }
  }
  return [...found].sort();
}

describe("RODO policy covers the schema (spec §10, §14)", () => {
  it("every table referencing users, vehicles or visits has an export and anonymisation decision", () => {
    const personal = personalTables();
    // The walk itself works: the phase-3 tables are in.
    expect(personal).toEqual(expect.arrayContaining(["users", "vehicles", "visits", "quotes", "appointments", "reminder_notifications"]));
    const missing = personal.filter((name) => !PERSONAL_DATA[name]);
    expect(missing, `add these tables to PERSONAL_DATA in src/server/rodo/personal-data.ts and handle them in rodo/service.ts`).toEqual([]);
  });

  it("lists only tables that exist", () => {
    const names = new Set(tables.map((t) => getTableName(t)));
    expect(Object.keys(PERSONAL_DATA).filter((name) => !names.has(name))).toEqual([]);
  });

  it("every entry says what happens on anonymisation", () => {
    for (const [name, p] of Object.entries(PERSONAL_DATA)) {
      expect(p.anonymise.trim(), name).not.toBe("");
      if (typeof p.export !== "string") expect(p.export.skip.trim(), name).not.toBe("");
    }
  });
});
