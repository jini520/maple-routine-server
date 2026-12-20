CREATE TABLE "cashbook_entry_hunt_cores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"price_meso" bigint,
	CONSTRAINT "cashbook_entry_hunt_cores_entry_item_unique" UNIQUE("entry_id","item_id"),
	CONSTRAINT "cashbook_entry_hunt_cores_quantity_positive" CHECK ("cashbook_entry_hunt_cores"."quantity" >= 1)
);
--> statement-breakpoint
ALTER TABLE "hunting_regions" ADD COLUMN "core_item_id" uuid;--> statement-breakpoint
ALTER TABLE "cashbook_entry_hunt_cores" ADD CONSTRAINT "cashbook_entry_hunt_cores_entry_id_cashbook_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."cashbook_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashbook_entry_hunt_cores" ADD CONSTRAINT "cashbook_entry_hunt_cores_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hunting_regions" ADD CONSTRAINT "hunting_regions_core_item_id_items_id_fk" FOREIGN KEY ("core_item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;