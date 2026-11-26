-- Release 1.1.0 (owner feedback 26.11.2026). Fail fast instead of hanging update-app when a stray session holds a lock.
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
CREATE TABLE "vehicle_service_intervals" (
	"vehicle_id" uuid NOT NULL,
	"service_action_id" uuid NOT NULL,
	"interval_km" integer,
	"interval_months" integer,
	"note" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "vehicle_service_intervals_vehicle_id_service_action_id_pk" PRIMARY KEY("vehicle_id","service_action_id"),
	CONSTRAINT "vehicle_service_intervals_some" CHECK ("vehicle_service_intervals"."interval_km" IS NOT NULL OR "vehicle_service_intervals"."interval_months" IS NOT NULL),
	CONSTRAINT "vehicle_service_intervals_range" CHECK (("vehicle_service_intervals"."interval_km" IS NULL OR "vehicle_service_intervals"."interval_km" BETWEEN 1 AND 1000000) AND ("vehicle_service_intervals"."interval_months" IS NULL OR "vehicle_service_intervals"."interval_months" BETWEEN 1 AND 240))
);
--> statement-breakpoint
ALTER TABLE "vehicles" ALTER COLUMN "current_owner_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "visits" ALTER COLUMN "number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vehicle_ownerships" ADD COLUMN "end_reason" text;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "mileage_requested_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "service_items" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "previous_number" text;--> statement-breakpoint
ALTER TABLE "vehicle_service_intervals" ADD CONSTRAINT "vehicle_service_intervals_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_service_intervals" ADD CONSTRAINT "vehicle_service_intervals_service_action_id_service_actions_id_fk" FOREIGN KEY ("service_action_id") REFERENCES "public"."service_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_items_batch_idx" ON "service_items" USING btree ("visit_id","batch_id") WHERE "service_items"."batch_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_number_present" CHECK ("visits"."number" IS NOT NULL OR "visits"."is_backfill");