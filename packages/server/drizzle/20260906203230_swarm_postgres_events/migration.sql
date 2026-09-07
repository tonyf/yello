CREATE TABLE "swarm_event" (
	"sourceId" uuid,
	"seqNum" bigint,
	"eventId" uuid NOT NULL,
	"body" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "swarm_event_pkey" PRIMARY KEY("sourceId","seqNum")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "swarm_event_operation_uidx" ON "swarm_event" ("sourceId","eventId");--> statement-breakpoint
ALTER TABLE "swarm_event" ADD CONSTRAINT "swarm_event_sourceId_conversation_source_id_fkey" FOREIGN KEY ("sourceId") REFERENCES "conversation_source"("id") ON DELETE CASCADE;