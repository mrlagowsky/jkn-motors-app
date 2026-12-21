-- Release 1.2.0 (owner feedback 15.12.2026). Fail fast instead of hanging update-app when a stray session holds a lock.
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "intake_protocol" jsonb;--> statement-breakpoint
ALTER TABLE "service_items" ADD COLUMN "gross_max_grosze" integer;--> statement-breakpoint
ALTER TABLE "service_items" ADD COLUMN "price_estimated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "gross_max_grosze" integer;
