ALTER TABLE "agent_profile" ADD COLUMN "visibility" text DEFAULT 'private' NOT NULL;--> statement-breakpoint
UPDATE "agent_profile" SET "visibility" = CASE WHEN "is_public" THEN 'public' ELSE 'private' END;--> statement-breakpoint
ALTER TABLE "agent_profile" DROP COLUMN "is_public";
