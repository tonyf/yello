CREATE INDEX "event_delivery_subscription_created_idx" ON "event_delivery" ("subscriptionId","createdAt","id");--> statement-breakpoint
CREATE INDEX "mcp_event_subscription_expires_idx" ON "mcp_event_subscription" ("expiresAt");--> statement-breakpoint
CREATE INDEX "mcp_event_delivery_delivery_idx" ON "mcp_event_delivery" ("deliveryId");--> statement-breakpoint
CREATE INDEX "mcp_event_subscription_rule_idx" ON "mcp_event_subscription" ("ruleId");
