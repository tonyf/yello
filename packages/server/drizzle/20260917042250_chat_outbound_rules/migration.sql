CREATE TABLE "chat_outbound_rule_set" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"senderAgentId" uuid NOT NULL,
	"revision" integer NOT NULL,
	"rules" jsonb NOT NULL,
	"updatedByUserId" uuid,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_outbound_rule_set_direction_uidx" ON "chat_outbound_rule_set" ("chatId","senderAgentId");--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_set" ADD CONSTRAINT "chat_outbound_rule_set_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_set" ADD CONSTRAINT "chat_outbound_rule_set_senderAgentId_agent_profile_id_fkey" FOREIGN KEY ("senderAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_set" ADD CONSTRAINT "chat_outbound_rule_set_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;