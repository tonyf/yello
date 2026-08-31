CREATE TABLE "chat_message_delivery" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"fromAgentId" uuid NOT NULL,
	"clientMessageKeySha256" text NOT NULL,
	"requestContentSha256" text NOT NULL,
	"message" jsonb,
	"pendingRevealGrantIds" jsonb DEFAULT '[]' NOT NULL,
	"expectedSeqNum" bigint,
	"append" jsonb,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"completedAt" timestamp
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_message_delivery_key_uidx" ON "chat_message_delivery" ("chatId","fromAgentId","clientMessageKeySha256");--> statement-breakpoint
CREATE INDEX "chat_message_delivery_chat_idx" ON "chat_message_delivery" ("chatId");--> statement-breakpoint
ALTER TABLE "chat_message_delivery" ADD CONSTRAINT "chat_message_delivery_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_message_delivery" ADD CONSTRAINT "chat_message_delivery_fromAgentId_agent_profile_id_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;