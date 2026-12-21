-- Release 1.2.0: data changes from the owner feedback of 15.12.2026.
-- Guarded: on an empty database (fresh install, tests) and on a second run it changes
-- nothing. audit_log is append-only, so it is only INSERTed into (actor_id NULL = "System").
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
-- Owner feedback 15.12.2026 (R7): the workshop protects the car with floor mats, not gloves.
-- Only an admin-saved intake list still holding "Rękawiczki" is changed (the default list is
-- in the code); the item keeps its place in the list. Visits already checked in keep what was
-- ticked then.
WITH plan AS (
  SELECT "key", "value"->'intake' AS before,
    (SELECT jsonb_agg(CASE WHEN e = '"Rękawiczki"'::jsonb THEN '"Dywaniki ochronne"'::jsonb ELSE e END ORDER BY i)
     FROM jsonb_array_elements("value"->'intake') WITH ORDINALITY AS a(e, i)) AS after
  FROM "settings"
  WHERE "key" = 'checklists'
    AND jsonb_typeof("value"->'intake') = 'array'
    AND "value"->'intake' @> '["Rękawiczki"]'::jsonb
), changed AS (
  UPDATE "settings" s SET "value" = jsonb_set(s."value", '{intake}', p.after), "updated_at" = now()
  FROM plan p
  WHERE s."key" = p."key"
  RETURNING s."key"
)
INSERT INTO "audit_log" ("entity", "entity_id", "action", "before", "after", "reason")
SELECT 'settings', p."key", 'update',
       jsonb_build_object('intake', p.before), jsonb_build_object('intake', p.after),
       'Dywaniki ochronne zamiast rękawiczek (opinia właściciela, 15.12.2026)'
FROM plan p JOIN changed c ON c."key" = p."key";
