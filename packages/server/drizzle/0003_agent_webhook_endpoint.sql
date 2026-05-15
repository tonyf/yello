CREATE TABLE "agent_webhook_endpoint" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"yello_agent_user_id" text NOT NULL,
	"url" text NOT NULL,
	"delivery_mode" text DEFAULT 'webhook' NOT NULL,
	"signing_secret" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp
);

ALTER TABLE "agent_webhook_endpoint" ADD CONSTRAINT "agent_webhook_endpoint_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "agent_webhook_endpoint" ADD CONSTRAINT "agent_webhook_endpoint_yello_agent_user_id_user_id_fk" FOREIGN KEY ("yello_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "agent_webhook_endpoint" ADD CONSTRAINT "agent_webhook_endpoint_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
CREATE INDEX "agentWebhookEndpoint_organizationId_idx" ON "agent_webhook_endpoint" USING btree ("organization_id");
CREATE INDEX "agentWebhookEndpoint_yelloAgentUserId_idx" ON "agent_webhook_endpoint" USING btree ("yello_agent_user_id");
CREATE INDEX "agentWebhookEndpoint_status_idx" ON "agent_webhook_endpoint" USING btree ("status");
