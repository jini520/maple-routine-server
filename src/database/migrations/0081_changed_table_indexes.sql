CREATE INDEX "boss_drops_change_seq_idx" ON "boss_drops" USING btree ("change_seq");--> statement-breakpoint
CREATE INDEX "boss_split_settings_character_id_change_seq_idx" ON "boss_split_settings" USING btree ("character_id","change_seq");--> statement-breakpoint
CREATE INDEX "manual_tracked_items_character_id_change_seq_idx" ON "manual_tracked_items" USING btree ("character_id","change_seq");