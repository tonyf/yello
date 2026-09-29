CREATE TABLE "agent_event_inbox" (
	"agentId" uuid PRIMARY KEY,
	"generation" uuid NOT NULL,
	"ackPosition" bigint DEFAULT 0 NOT NULL,
	"ownerId" uuid,
	"context" text,
	"fencingToken" uuid,
	"leaseExpiresAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "event_delivery" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"userId" uuid NOT NULL,
	"eventType" text NOT NULL,
	"eventId" text NOT NULL,
	"agentId" uuid NOT NULL,
	"subscriptionId" uuid NOT NULL,
	"generation" uuid,
	"position" bigint,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_delivery_event_agent_uidx" UNIQUE("userId","eventType","eventId","agentId")
);
--> statement-breakpoint
CREATE TABLE "event_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"agentId" uuid NOT NULL,
	"type" text NOT NULL,
	"key" text,
	"instruction" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "event_delivery_agentId_idx" ON "event_delivery" ("agentId");--> statement-breakpoint
CREATE UNIQUE INDEX "event_subscription_rule_uidx" ON "event_subscription" ("agentId","type",coalesce("key", ''),md5(coalesce("instruction", '')));--> statement-breakpoint
CREATE INDEX "event_subscription_type_idx" ON "event_subscription" ("type");--> statement-breakpoint
ALTER TABLE "agent_event_inbox" ADD CONSTRAINT "agent_event_inbox_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_delivery" ADD CONSTRAINT "event_delivery_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_delivery" ADD CONSTRAINT "event_delivery_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_subscription" ADD CONSTRAINT "event_subscription_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;