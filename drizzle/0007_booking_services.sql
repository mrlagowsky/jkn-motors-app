ALTER TABLE "appointments" ADD COLUMN "services" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "arrival_time" text;--> statement-breakpoint
-- Bookings made before 02.11.2026 keep the drop-off time they were confirmed with.
UPDATE "appointments" SET "arrival_time" = CASE WHEN "part" = 'morning' THEN '08:00' ELSE '13:00' END WHERE "arrival_time" IS NULL;--> statement-breakpoint
-- R4 (owner, 02.11.2026): the final quality check is done by an experienced
-- person. Employees who could pass it until now (records.close) keep that ability.
UPDATE "users" SET "capabilities" = array_append("capabilities", 'quality.check')
WHERE "role" = 'employee' AND 'records.close' = ANY("capabilities") AND NOT ('quality.check' = ANY("capabilities"));