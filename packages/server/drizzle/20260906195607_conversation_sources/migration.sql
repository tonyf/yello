CREATE TABLE "conversation_source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid,
	"swarmId" uuid,
	"mode" text DEFAULT 'legacy' NOT NULL,
	"provisionedAt" timestamp,
	"snapshotSeqNum" text,
	"importId" uuid,
	"importManifestSeqNum" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_source_resource_check" CHECK (("chatId" IS NULL) <> ("swarmId" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_source_chat_uidx" ON "conversation_source" ("chatId");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_source_swarm_uidx" ON "conversation_source" ("swarmId");--> statement-breakpoint
ALTER TABLE "conversation_source" ADD CONSTRAINT "conversation_source_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "conversation_source" ADD CONSTRAINT "conversation_source_swarmId_swarm_id_fkey" FOREIGN KEY ("swarmId") REFERENCES "swarm"("id") ON DELETE CASCADE;