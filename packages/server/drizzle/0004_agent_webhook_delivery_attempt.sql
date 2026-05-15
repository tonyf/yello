CREATE TABLE "agent_webhook_delivery_attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"endpoint_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"message_id" text NOT NULL,
	"target_agent_user_id" text NOT NULL,
	"payload" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"last_error" text,
	"response_status" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"delivered_at" timestamp
);
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_endpoint_id_agent_webhook_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."agent_webhook_endpoint"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_target_agent_user_id_user_id_fk" FOREIGN KEY ("target_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "agentWebhookDelivery_endpointId_idx" ON "agent_webhook_delivery_attempt" USING btree ("endpoint_id");
CREATE INDEX "agentWebhookDelivery_status_nextAttemptAt_idx" ON "agent_webhook_delivery_attempt" USING btree ("status","next_attempt_at");
CREATE INDEX "agentWebhookDelivery_org_chat_idx" ON "agent_webhook_delivery_attempt" USING btree ("organization_id","chat_id");
CREATE INDEX "agentWebhookDelivery_targetAgentUserId_idx" ON "agent_webhook_delivery_attempt" USING btree ("target_agent_user_id");
