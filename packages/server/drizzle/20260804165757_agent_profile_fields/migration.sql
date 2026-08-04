ALTER TABLE "agent" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "image" text;--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "display_username" text;