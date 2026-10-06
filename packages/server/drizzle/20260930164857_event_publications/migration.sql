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
	"publicationId" uuid NOT NULL,
	"userId" uuid NOT NULL,
	"eventType" text NOT NULL,
	"eventId" text NOT NULL,
	"agentId" uuid NOT NULL,
	"subscriptionId" uuid NOT NULL,
	"record" jsonb NOT NULL,
	"generation" uuid,
	"position" bigint,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_delivery_event_agent_uidx" UNIQUE("publicationId","agentId")
);
--> statement-breakpoint
CREATE TABLE "event_publication" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"userId" uuid NOT NULL,
	"eventType" text NOT NULL,
	"eventId" text NOT NULL,
	"input" jsonb NOT NULL,
	"routing" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone DEFAULT now() + interval '10 days' NOT NULL,
	CONSTRAINT "event_publication_identity_uidx" UNIQUE("userId","eventType","eventId")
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
CREATE INDEX "event_publication_expiresAt_idx" ON "event_publication" ("expiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "event_subscription_rule_uidx" ON "event_subscription" ("agentId","type",coalesce("key", ''),md5(coalesce("instruction", '')));--> statement-breakpoint
CREATE INDEX "event_subscription_type_idx" ON "event_subscription" ("type");--> statement-breakpoint
ALTER TABLE "agent_event_inbox" ADD CONSTRAINT "agent_event_inbox_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_delivery" ADD CONSTRAINT "event_delivery_publicationId_event_publication_id_fkey" FOREIGN KEY ("publicationId") REFERENCES "event_publication"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_delivery" ADD CONSTRAINT "event_delivery_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_delivery" ADD CONSTRAINT "event_delivery_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_publication" ADD CONSTRAINT "event_publication_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_subscription" ADD CONSTRAINT "event_subscription_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE TABLE "agent_event_inbox_deletion" (
	"agent_id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_delivery_attempt" (
	"id" uuid PRIMARY KEY,
	"deliveryId" uuid NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_event_inbox_deletion_next_attempt_idx" ON "agent_event_inbox_deletion" ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "event_delivery_attempt_delivery_idx" ON "event_delivery_attempt" ("deliveryId");--> statement-breakpoint
ALTER TABLE "event_delivery_attempt" ADD CONSTRAINT "event_delivery_attempt_deliveryId_event_delivery_id_fkey" FOREIGN KEY ("deliveryId") REFERENCES "event_delivery"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- Existing deliveries may already have reached S2; absence of a SQL position is not proof of non-dispatch.
INSERT INTO "event_delivery_attempt" ("id", "deliveryId") SELECT gen_random_uuid(), "id" FROM "event_delivery";
--> statement-breakpoint
CREATE FUNCTION queue_agent_event_inbox_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO agent_event_inbox_deletion (agent_id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER agent_event_inbox_deletion_queue AFTER DELETE ON agent_profile
  FOR EACH ROW EXECUTE FUNCTION queue_agent_event_inbox_deletion();
--> statement-breakpoint
CREATE TABLE "event_inbox_stream" (
	"generation" uuid PRIMARY KEY,
	"agentId" uuid NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"nextAttemptAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "event_inbox_stream_next_attempt_idx" ON "event_inbox_stream" ("nextAttemptAt");
--> statement-breakpoint
-- Preserve cleanup tracking for any inbox already present during migration.
INSERT INTO "event_inbox_stream" ("generation", "agentId") SELECT "generation", "agentId" FROM "agent_event_inbox" ON CONFLICT DO NOTHING;
