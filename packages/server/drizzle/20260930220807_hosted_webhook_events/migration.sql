CREATE TABLE "mcp_event_delivery" (
	"id" text PRIMARY KEY,
	"subscriptionId" text NOT NULL,
	"deliveryId" uuid NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"nextAttemptAt" timestamp with time zone DEFAULT now() NOT NULL,
	"completedAt" timestamp with time zone,
	"lastStatus" integer,
	"leaseToken" uuid,
	"leaseExpiresAt" timestamp with time zone,
	CONSTRAINT "mcp_event_delivery_identity_uidx" UNIQUE("subscriptionId","deliveryId")
);
--> statement-breakpoint
CREATE TABLE "mcp_event_subscription" (
	"id" text PRIMARY KEY,
	"grantId" uuid NOT NULL,
	"ruleId" uuid NOT NULL,
	"scopeCeiling" text[] NOT NULL,
	"callbackUrl" text NOT NULL,
	"secret" text NOT NULL,
	"previousSecret" text,
	"previousSecretExpiresAt" timestamp with time zone,
	"verifiedUntil" timestamp with time zone NOT NULL,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mcp_event_delivery_due_idx" ON "mcp_event_delivery" ("status","nextAttemptAt");--> statement-breakpoint
CREATE INDEX "mcp_event_subscription_grant_idx" ON "mcp_event_subscription" ("grantId");--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD CONSTRAINT "mcp_event_delivery_qNoy8OFhDdz1_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "mcp_event_subscription"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD CONSTRAINT "mcp_event_delivery_deliveryId_event_delivery_id_fkey" FOREIGN KEY ("deliveryId") REFERENCES "event_delivery"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ADD CONSTRAINT "mcp_event_subscription_grantId_mcp_agent_grant_id_fkey" FOREIGN KEY ("grantId") REFERENCES "mcp_agent_grant"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ADD CONSTRAINT "mcp_event_subscription_ruleId_event_subscription_id_fkey" FOREIGN KEY ("ruleId") REFERENCES "event_subscription"("id") ON DELETE CASCADE;