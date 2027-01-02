ALTER TABLE "maspi_basket_items" DROP CONSTRAINT "maspi_basket_items_item_scope_unique";--> statement-breakpoint
ALTER TABLE "maspi_basket_items" ADD COLUMN "month" date;--> statement-breakpoint
UPDATE "maspi_basket_items" SET "month" = '2026-10-01';--> statement-breakpoint
ALTER TABLE "maspi_basket_items" ALTER COLUMN "month" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "maspi_basket_items" ADD CONSTRAINT "maspi_basket_items_month_item_scope_unique" UNIQUE("month","item_id","scope_type","scope_id");
