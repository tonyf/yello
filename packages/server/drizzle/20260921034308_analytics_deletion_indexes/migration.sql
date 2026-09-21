DROP INDEX "analytics_deletion_next_attempt_idx";--> statement-breakpoint
CREATE INDEX "analytics_agent_identity_user_id_idx" ON "analytics_agent_identity" ("user_id");--> statement-breakpoint
CREATE INDEX "analytics_deletion_status_next_attempt_idx" ON "analytics_deletion" ("status","next_attempt_at");