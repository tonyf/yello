ALTER TABLE "mcp_cloud_checkpoint" ADD COLUMN "gapEvidence" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_cloud_policy" ADD COLUMN "prunedThrough" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_cloud_monitor" ADD CONSTRAINT "mcp_cloud_monitor_transition" UNIQUE("bindingId","transitionId");