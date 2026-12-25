CREATE INDEX "usage_events_user_id_occurred_at_idx" ON "usage_events" USING btree ("user_id","occurred_at");--> statement-breakpoint
DROP INDEX "usage_events_user_id_idx";
