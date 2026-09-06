CREATE TABLE "agent_event_route" (
	"id" uuid PRIMARY KEY,
	"userId" uuid NOT NULL,
	"agentId" uuid NOT NULL,
	"hostId" uuid NOT NULL,
	"authHostId" text NOT NULL,
	"harness" text NOT NULL,
	"sessionId" text NOT NULL,
	"contextHash" text NOT NULL,
	"scopeKind" text NOT NULL,
	"scopeId" uuid NOT NULL,
	"tokenHash" text NOT NULL,
	"sourceGeneration" uuid NOT NULL,
	"startNextSeqNum" text,
	"active" boolean DEFAULT true NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_event_route_scope_idx" ON "agent_event_route" ("agentId","scopeKind","scopeId") WHERE "active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_event_route_session_idx" ON "agent_event_route" ("userId","hostId","harness","sessionId") WHERE "active" = true;--> statement-breakpoint
ALTER TABLE "agent_event_route" ADD CONSTRAINT "agent_event_route_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_event_route" ADD CONSTRAINT "agent_event_route_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_event_route" ADD CONSTRAINT "agent_event_route_sourceGeneration_conversation_source_id_fkey" FOREIGN KEY ("sourceGeneration") REFERENCES "conversation_source"("id") ON DELETE CASCADE;
