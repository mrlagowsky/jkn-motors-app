CREATE TYPE "public"."item_approval" AS ENUM('approved', 'pending', 'declined');--> statement-breakpoint
CREATE TYPE "public"."quote_status" AS ENUM('sent', 'accepted', 'rejected', 'expired', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."quote_type" AS ENUM('initial', 'additional');--> statement-breakpoint
CREATE TYPE "public"."appointment_source" AS ENUM('online', 'staff', 'request');--> statement-breakpoint
CREATE TYPE "public"."appointment_status" AS ENUM('scheduled', 'checked_in', 'cancelled', 'no_show');--> statement-breakpoint
CREATE TYPE "public"."bay_type" AS ENUM('mechanical', 'bodywork');--> statement-breakpoint
CREATE TYPE "public"."day_part" AS ENUM('morning', 'afternoon');--> statement-breakpoint
ALTER TYPE "public"."request_type" ADD VALUE 'quote';--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visit_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"type" "quote_type" NOT NULL,
	"status" "quote_status" DEFAULT 'sent' NOT NULL,
	"lines" jsonb NOT NULL,
	"net_grosze" integer NOT NULL,
	"gross_grosze" integer NOT NULL,
	"reason" text,
	"message" text,
	"media_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"valid_until" date NOT NULL,
	"sent_at" timestamp (3) with time zone NOT NULL,
	"sent_by" uuid NOT NULL,
	"decision" jsonb,
	"decided_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "appointments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"bay_id" uuid,
	"day" date NOT NULL,
	"part" "day_part" NOT NULL,
	"end_day" date NOT NULL,
	"end_part" "day_part" NOT NULL,
	"half_days" integer NOT NULL,
	"category_id" text,
	"what" text NOT NULL,
	"note" text,
	"status" "appointment_status" DEFAULT 'scheduled' NOT NULL,
	"source" "appointment_source" NOT NULL,
	"request_id" uuid,
	"reminder_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"recommendation_id" uuid,
	"visit_id" uuid,
	"cancelled_at" timestamp (3) with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "appointments_half_days_positive" CHECK ("appointments"."half_days" >= 1)
);
--> statement-breakpoint
CREATE TABLE "bay_closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bay_id" uuid,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"part" "day_part",
	"reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "bays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"type" "bay_type" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
ALTER TABLE "service_items" ADD COLUMN "approval_status" "item_approval" DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_bay_id_bays_id_fk" FOREIGN KEY ("bay_id") REFERENCES "public"."bays"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_request_id_customer_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."customer_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bay_closures" ADD CONSTRAINT "bay_closures_bay_id_bays_id_fk" FOREIGN KEY ("bay_id") REFERENCES "public"."bays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_visit_version_key" ON "quotes" USING btree ("visit_id","version");--> statement-breakpoint
CREATE INDEX "quotes_status_idx" ON "quotes" USING btree ("status","valid_until");--> statement-breakpoint
CREATE INDEX "appointments_day_idx" ON "appointments" USING btree ("day","end_day");--> statement-breakpoint
CREATE INDEX "appointments_customer_idx" ON "appointments" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "bay_closures_days_idx" ON "bay_closures" USING btree ("from_day","to_day");--> statement-breakpoint
-- The hall: 4 lifts and 1 bodywork bay [FAKT, SPEC.md §2]; names are editable.
INSERT INTO "bays" ("name", "type", "sort_order") VALUES
	('Stanowisko 1', 'mechanical', 1),
	('Stanowisko 2', 'mechanical', 2),
	('Stanowisko 3', 'mechanical', 3),
	('Stanowisko 4', 'mechanical', 4),
	('Blacharnia', 'bodywork', 5);