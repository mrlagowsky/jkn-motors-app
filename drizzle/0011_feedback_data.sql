-- Release 1.1.0: data changes from the owner feedback of 26.11.2026.
-- Every statement is guarded: on an empty database (fresh install, tests) and on a
-- second run it changes nothing. audit_log is append-only, so it is only INSERTed into
-- (actor_id NULL = "System" in Administracja -> Dziennik).
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
-- Owner feedback 26.11.2026 (numbering 1/3): keep every old JKN-YYYY-NNNN number in
-- previous_number, for search ("dawniej ...") and as the old -> new map.
UPDATE "visits" SET "previous_number" = "number"
WHERE "previous_number" IS NULL AND "number" LIKE 'JKN-%';
--> statement-breakpoint
-- Owner feedback 26.11.2026 (numbering 2/3): work orders are numbered "N/YYYY", consecutive
-- per Europe/Warsaw year by check-in time; cancelled orders keep a number. Runs only while
-- old-format numbers exist, touches only rows whose number changes, logs each as System.
WITH ranked AS (
  SELECT "id",
         extract(year FROM "checked_in_at" AT TIME ZONE 'Europe/Warsaw')::int AS y,
         row_number() OVER (
           PARTITION BY extract(year FROM "checked_in_at" AT TIME ZONE 'Europe/Warsaw')
           ORDER BY "checked_in_at", "previous_number", "id"
         ) AS n
  FROM "visits"
  WHERE NOT "is_backfill"
    AND EXISTS (SELECT 1 FROM "visits" o WHERE o."number" LIKE 'JKN-%')
), changed AS (
  UPDATE "visits" v SET "number" = r.n || '/' || r.y, "updated_at" = now()
  FROM ranked r
  WHERE v."id" = r."id" AND v."number" IS DISTINCT FROM (r.n || '/' || r.y)
  RETURNING v."id", v."previous_number" AS old_number, v."number" AS new_number
)
INSERT INTO "audit_log" ("entity", "entity_id", "action", "before", "after", "reason")
SELECT 'visit', "id"::text, 'renumber',
       jsonb_build_object('number', old_number), jsonb_build_object('number', new_number),
       'Numeracja zleceń N/RRRR (opinia właściciela, 26.11.2026)'
FROM changed;
--> statement-breakpoint
-- Owner feedback 26.11.2026 (numbering 3/3): historic entries ("Wpis historyczny",
-- "Serwis poza JKN Motors") are not work orders and get no number; the old one stays
-- in previous_number.
WITH cleared AS (
  UPDATE "visits" SET "number" = NULL, "updated_at" = now()
  WHERE "is_backfill" AND "number" IS NOT NULL
  RETURNING "id", "previous_number"
)
INSERT INTO "audit_log" ("entity", "entity_id", "action", "before", "after", "reason")
SELECT 'visit', "id"::text, 'renumber',
       jsonb_build_object('number', "previous_number"), jsonb_build_object('number', NULL),
       'Wpis historyczny bez numeru zlecenia (opinia właściciela, 26.11.2026)'
FROM cleared;
--> statement-breakpoint
-- Owner feedback 26.11.2026: the yearly counters continue after each year's highest
-- "N/YYYY" number. Years without any numbered order (only historic entries) lose their row.
DELETE FROM "visit_counters" c
WHERE NOT EXISTS (
  SELECT 1 FROM "visits" v
  WHERE v."number" ~ '^[0-9]+/[0-9]{4}$' AND split_part(v."number", '/', 2)::int = c."year"
);
--> statement-breakpoint
INSERT INTO "visit_counters" ("year", "last")
SELECT split_part("number", '/', 2)::int, max(split_part("number", '/', 1)::int)
FROM "visits"
WHERE "number" ~ '^[0-9]+/[0-9]{4}$'
GROUP BY 1
ON CONFLICT ("year") DO UPDATE SET "last" = EXCLUDED."last"
WHERE "visit_counters"."last" IS DISTINCT FROM EXCLUDED."last";
--> statement-breakpoint
-- Owner feedback 26.11.2026 (R5): the torque confirmation never blocks and brake fluid has
-- no wheel bolts to torque. Only the seeded row still holding the flag is changed.
WITH changed AS (
  UPDATE "service_actions" SET "requires_torque" = false, "updated_at" = now()
  WHERE "name_pl" = 'Płyn hamulcowy' AND "requires_torque"
  RETURNING "id"
)
INSERT INTO "audit_log" ("entity", "entity_id", "action", "before", "after", "reason")
SELECT 'service_action', "id"::text, 'update',
       '{"requiresTorque":true}'::jsonb, '{"requiresTorque":false}'::jsonb,
       'Aktualizacja 1.1 (opinia właściciela, 26.11.2026)'
FROM changed;
--> statement-breakpoint
-- Owner feedback 26.11.2026: employees work in the simple workshop view unless they hold
-- the new "customers.view" (office) capability. Employees holding every capability so far
-- keep the office view (+ customers.view); everyone else loses customers.create,
-- customers.vip and sms.send (they imply customers.view). Admins are not touched.
WITH plan AS (
  SELECT "id", "capabilities" AS before,
    CASE WHEN "capabilities" @> ARRAY['customers.create','customers.vip','costs.view','costs.edit','sms.send','records.close','records.edit_closed','quality.check']::text[]
      THEN array_prepend('customers.view', "capabilities")
      ELSE ARRAY(SELECT c FROM unnest("capabilities") c WHERE c NOT IN ('customers.create','customers.vip','sms.send'))
    END AS after
  FROM "users"
  WHERE "role" = 'employee' AND NOT ('customers.view' = ANY("capabilities"))
), changed AS (
  UPDATE "users" u SET "capabilities" = p.after, "updated_at" = now()
  FROM plan p
  WHERE u."id" = p."id" AND u."capabilities" IS DISTINCT FROM p.after
  RETURNING u."id"
)
INSERT INTO "audit_log" ("entity", "entity_id", "action", "before", "after", "reason")
SELECT 'employee', p."id"::text, 'update',
       jsonb_build_object('capabilities', to_jsonb(p.before)),
       jsonb_build_object('capabilities', to_jsonb(p.after)),
       'Uproszczony widok warsztatu (opinia właściciela, 26.11.2026)'
FROM plan p JOIN changed c ON c."id" = p."id";
