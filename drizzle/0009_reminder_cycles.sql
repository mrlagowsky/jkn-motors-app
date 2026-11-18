ALTER TABLE "reminder_notifications" DROP CONSTRAINT "reminder_notifications_reminder_id_reminders_id_fk";
--> statement-breakpoint
DROP INDEX "reminder_notifications_step_key";--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "cycle" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "reminder_notifications" ADD COLUMN "cycle" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "reminder_notifications" ADD CONSTRAINT "reminder_notifications_reminder_id_reminders_id_fk" FOREIGN KEY ("reminder_id") REFERENCES "public"."reminders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_notifications_step_key" ON "reminder_notifications" USING btree ("reminder_id","cycle","step");