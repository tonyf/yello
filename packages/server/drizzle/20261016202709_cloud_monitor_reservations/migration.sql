ALTER TABLE "mcp_cloud_monitor" ADD COLUMN "setupPredecessorId" uuid;--> statement-breakpoint
ALTER TABLE "mcp_cloud_monitor" ADD COLUMN "setupRevision" integer;--> statement-breakpoint
ALTER TABLE "mcp_cloud_monitor" ADD CONSTRAINT "mcp_cloud_monitor_setup_reservation" UNIQUE("setupPredecessorId","setupRevision");