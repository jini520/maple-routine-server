CREATE TABLE "parties" (
	"id" uuid PRIMARY KEY NOT NULL,
	"nexon_account_id" uuid NOT NULL,
	"alarm_minutes_before" integer,
	"memo" text,
	"change_seq" bigint DEFAULT nextval('record_change_seq') NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "party_bosses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"party_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"boss_difficulty_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	CONSTRAINT "party_bosses_party_order_unique" UNIQUE("party_id","sort_order")
);
--> statement-breakpoint
ALTER TABLE "party_appointments" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_nexon_account_id_nexon_accounts_id_fk" FOREIGN KEY ("nexon_account_id") REFERENCES "public"."nexon_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_bosses" ADD CONSTRAINT "party_bosses_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_bosses" ADD CONSTRAINT "party_bosses_boss_difficulty_id_boss_difficulties_id_fk" FOREIGN KEY ("boss_difficulty_id") REFERENCES "public"."boss_difficulties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_bosses" ADD CONSTRAINT "party_bosses_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "parties_nexon_account_id_idx" ON "parties" USING btree ("nexon_account_id");--> statement-breakpoint
CREATE INDEX "parties_deleted_change_seq_idx" ON "parties" USING btree ("change_seq") WHERE "parties"."deleted_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "party_appointments" ADD CONSTRAINT "party_appointments_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "party_appointments_party_id_idx" ON "party_appointments" USING btree ("party_id");--> statement-breakpoint
CREATE TRIGGER "parties_change_seq" BEFORE INSERT OR UPDATE ON "parties" FOR EACH ROW EXECUTE FUNCTION "bump_change_seq"();
