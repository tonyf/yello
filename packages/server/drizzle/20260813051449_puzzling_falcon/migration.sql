ALTER TABLE "agent" ADD COLUMN "kind" text;--> statement-breakpoint
UPDATE "agent" SET "kind" = 'persistent' WHERE "kind" IS NULL;--> statement-breakpoint
ALTER TABLE "agent" ALTER COLUMN "kind" SET DEFAULT 'ephemeral';--> statement-breakpoint
ALTER TABLE "agent" ALTER COLUMN "kind" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agent" ALTER COLUMN "is_public" SET DEFAULT false;
