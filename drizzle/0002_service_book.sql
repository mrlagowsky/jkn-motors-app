CREATE TYPE "public"."mileage_source" AS ENUM('visit', 'staff', 'customer');--> statement-breakpoint
CREATE TYPE "public"."mileage_unit" AS ENUM('km', 'mi');--> statement-breakpoint
CREATE TYPE "public"."vehicle_origin" AS ENUM('eu', 'usa', 'other');--> statement-breakpoint
CREATE TYPE "public"."vehicle_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "public"."recommendation_severity" AS ENUM('urgent', 'soon', 'monitor');--> statement-breakpoint
CREATE TYPE "public"."recommendation_status" AS ENUM('open', 'scheduled', 'done', 'declined');--> statement-breakpoint
CREATE TYPE "public"."reminder_source" AS ENUM('item', 'recommendation', 'inspection', 'seasonal', 'manual');--> statement-breakpoint
CREATE TYPE "public"."reminder_state" AS ENUM('upcoming', 'due_soon', 'due', 'overdue', 'done', 'booked', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."visit_status" AS ENUM('requested', 'scheduled', 'checked_in', 'diagnosing', 'quote_pending', 'waiting_parts', 'in_progress', 'quality_check', 'ready', 'delivered', 'on_hold', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."media_stage" AS ENUM('intake', 'diagnosis', 'in_progress', 'replaced_parts', 'done');--> statement-breakpoint
CREATE TYPE "public"."media_status" AS ENUM('uploading', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."media_type" AS ENUM('photo', 'video');--> statement-breakpoint
CREATE TYPE "public"."notify_choice" AS ENUM('none', 'push_email', 'sms');--> statement-breakpoint
CREATE TABLE "mileage_readings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"value" integer NOT NULL,
	"unit" "mileage_unit" DEFAULT 'km' NOT NULL,
	"value_km" integer NOT NULL,
	"read_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"source" "mileage_source" NOT NULL,
	"visit_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "recent_views" (
	"user_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"viewed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recent_views_user_id_entity_entity_id_pk" PRIMARY KEY("user_id","entity","entity_id")
);
--> statement-breakpoint
CREATE TABLE "vehicle_ownerships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"from" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"to" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"current_owner_id" uuid NOT NULL,
	"vin" text,
	"make" text NOT NULL,
	"model" text NOT NULL,
	"version" text,
	"model_year" integer,
	"colour" text,
	"colour_hex" text,
	"plate" text,
	"plate_normalized" text,
	"origin" "vehicle_origin" DEFAULT 'eu' NOT NULL,
	"engine" text,
	"fuel" text,
	"inspection_valid_until" date,
	"cover_photo_id" uuid,
	"nickname" text,
	"status" "vehicle_status" DEFAULT 'active' NOT NULL,
	"archived_reason" text,
	"km_per_day" real,
	"notes" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "vehicles_vin_format" CHECK ("vehicles"."vin" IS NULL OR "vehicles"."vin" ~ '^[A-HJ-NPR-Z0-9]{17}$'),
	CONSTRAINT "vehicles_model_year" CHECK ("vehicles"."model_year" IS NULL OR "vehicles"."model_year" BETWEEN 1900 AND 2100)
);
--> statement-breakpoint
CREATE TABLE "recommendations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"visit_id" uuid,
	"title" text NOT NULL,
	"reason" text,
	"severity" "recommendation_severity" DEFAULT 'soon' NOT NULL,
	"due_date" date,
	"due_km" integer,
	"cost_min_grosze" integer,
	"cost_max_grosze" integer,
	"status" "recommendation_status" DEFAULT 'open' NOT NULL,
	"declined_reason" text,
	"resolved_by_item_id" uuid,
	"visible_to_customer" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"source_type" "reminder_source" NOT NULL,
	"source_id" uuid,
	"service_action_id" uuid,
	"title" text NOT NULL,
	"due_date" date,
	"due_km" integer,
	"projected_due_date" date,
	"state" "reminder_state" DEFAULT 'upcoming' NOT NULL,
	"snoozed_until" date,
	"assigned_to" uuid,
	"closed_reason" text,
	"note" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "reminders_due_present" CHECK ("reminders"."due_date" IS NOT NULL OR "reminders"."due_km" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "service_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visit_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"service_action_id" uuid,
	"name" text NOT NULL,
	"category_id" text,
	"kind" "item_kind" DEFAULT 'other' NOT NULL,
	"component" text,
	"description" text,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"labour_hours" numeric(6, 2),
	"labour_net_grosze" integer DEFAULT 0 NOT NULL,
	"parts_net_grosze" integer DEFAULT 0 NOT NULL,
	"vat_rate" numeric(5, 2) DEFAULT 23 NOT NULL,
	"gross_grosze" integer DEFAULT 0 NOT NULL,
	"performed_by" uuid,
	"performed_at" timestamp (3) with time zone,
	"torque_confirmed" boolean DEFAULT false NOT NULL,
	"extra_approval" jsonb,
	"next_due_date" date,
	"next_due_km" integer,
	"visible_to_customer" boolean DEFAULT true NOT NULL,
	"resolves_recommendation_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "service_items_money_nonneg" CHECK ("service_items"."labour_net_grosze" >= 0 AND "service_items"."parts_net_grosze" >= 0)
);
--> statement-breakpoint
CREATE TABLE "visit_counters" (
	"year" integer PRIMARY KEY NOT NULL,
	"last" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visit_status_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visit_id" uuid NOT NULL,
	"from" "visit_status",
	"to" "visit_status" NOT NULL,
	"by" uuid,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"comment" text,
	"notified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"status" "visit_status" DEFAULT 'checked_in' NOT NULL,
	"checked_in_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"eta" date,
	"delivered_at" timestamp (3) with time zone,
	"mileage_in_km" integer,
	"mileage_out_km" integer,
	"customer_request" text,
	"intake_checklist" jsonb,
	"scope_approval" jsonb,
	"assigned_employee_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"diagnosis_no_video_reason" text,
	"quality_check" jsonb,
	"parts_shown" boolean,
	"parts_not_shown_reason" text,
	"summary_for_customer" text,
	"is_backfill" boolean DEFAULT false NOT NULL,
	"external_workshop_name" text,
	"locked_at" timestamp (3) with time zone,
	"last_progress_notified_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "media_type" NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"visit_id" uuid,
	"service_item_id" uuid,
	"progress_update_id" uuid,
	"recommendation_id" uuid,
	"stage" "media_stage",
	"caption" text,
	"storage_key" text NOT NULL,
	"original_name" text,
	"mime_type" text,
	"size" bigint DEFAULT 0 NOT NULL,
	"width" integer,
	"height" integer,
	"duration_seconds" real,
	"variants" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "media_status" DEFAULT 'uploading' NOT NULL,
	"error" text,
	"visible_to_customer" boolean DEFAULT true NOT NULL,
	"marketing_ok" boolean DEFAULT false NOT NULL,
	"plates_blurred" boolean DEFAULT false NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "progress_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visit_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"text" text,
	"stage" text,
	"notify" "notify_choice" DEFAULT 'none' NOT NULL,
	"visible_to_customer" boolean DEFAULT true NOT NULL,
	"published_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"last_used_at" timestamp (3) with time zone,
	"failed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "short_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"target" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"scope" jsonb NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
ALTER TABLE "mileage_readings" ADD CONSTRAINT "mileage_readings_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recent_views" ADD CONSTRAINT "recent_views_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_ownerships" ADD CONSTRAINT "vehicle_ownerships_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_ownerships" ADD CONSTRAINT "vehicle_ownerships_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_current_owner_id_users_id_fk" FOREIGN KEY ("current_owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_service_action_id_service_actions_id_fk" FOREIGN KEY ("service_action_id") REFERENCES "public"."service_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_items" ADD CONSTRAINT "service_items_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_items" ADD CONSTRAINT "service_items_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_items" ADD CONSTRAINT "service_items_service_action_id_service_actions_id_fk" FOREIGN KEY ("service_action_id") REFERENCES "public"."service_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_items" ADD CONSTRAINT "service_items_performed_by_users_id_fk" FOREIGN KEY ("performed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_status_changes" ADD CONSTRAINT "visit_status_changes_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_service_item_id_service_items_id_fk" FOREIGN KEY ("service_item_id") REFERENCES "public"."service_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress_updates" ADD CONSTRAINT "progress_updates_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress_updates" ADD CONSTRAINT "progress_updates_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mileage_readings_vehicle_idx" ON "mileage_readings" USING btree ("vehicle_id","read_at");--> statement-breakpoint
CREATE INDEX "recent_views_user_idx" ON "recent_views" USING btree ("user_id","viewed_at");--> statement-breakpoint
CREATE INDEX "vehicle_ownerships_vehicle_idx" ON "vehicle_ownerships" USING btree ("vehicle_id");--> statement-breakpoint
CREATE INDEX "vehicle_ownerships_customer_idx" ON "vehicle_ownerships" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicles_vin_key" ON "vehicles" USING btree ("vin");--> statement-breakpoint
CREATE INDEX "vehicles_owner_idx" ON "vehicles" USING btree ("current_owner_id");--> statement-breakpoint
CREATE INDEX "vehicles_plate_idx" ON "vehicles" USING btree ("plate_normalized");--> statement-breakpoint
CREATE INDEX "recommendations_vehicle_idx" ON "recommendations" USING btree ("vehicle_id","status");--> statement-breakpoint
CREATE INDEX "reminders_vehicle_idx" ON "reminders" USING btree ("vehicle_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "reminders_source_key" ON "reminders" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "service_items_visit_idx" ON "service_items" USING btree ("visit_id","sort_order");--> statement-breakpoint
CREATE INDEX "service_items_vehicle_idx" ON "service_items" USING btree ("vehicle_id");--> statement-breakpoint
CREATE INDEX "visit_status_changes_visit_idx" ON "visit_status_changes" USING btree ("visit_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "visits_number_key" ON "visits" USING btree ("number");--> statement-breakpoint
CREATE INDEX "visits_vehicle_idx" ON "visits" USING btree ("vehicle_id","checked_in_at");--> statement-breakpoint
CREATE INDEX "visits_customer_idx" ON "visits" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "visits_status_idx" ON "visits" USING btree ("status");--> statement-breakpoint
CREATE INDEX "media_assets_visit_idx" ON "media_assets" USING btree ("visit_id","created_at");--> statement-breakpoint
CREATE INDEX "media_assets_vehicle_idx" ON "media_assets" USING btree ("vehicle_id","created_at");--> statement-breakpoint
CREATE INDEX "media_assets_update_idx" ON "media_assets" USING btree ("progress_update_id");--> statement-breakpoint
CREATE INDEX "progress_updates_visit_idx" ON "progress_updates" USING btree ("visit_id","published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "short_links_token_key" ON "short_links" USING btree ("token_hash");