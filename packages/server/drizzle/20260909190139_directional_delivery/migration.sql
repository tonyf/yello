-- Prelaunch reset authorized: old offsets cannot represent two directions.
DELETE FROM "chat";
--> statement-breakpoint
CREATE TABLE "chat_writer" (
	"chatId" uuid NOT NULL,
	"agentId" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"ownerId" uuid NOT NULL,
	"context" text NOT NULL,
	"fencingToken" uuid NOT NULL,
	"status" text NOT NULL
);
--> statement-breakpoint
DROP TABLE "chat_message_delivery";--> statement-breakpoint
DROP TABLE "chat_read_cursor";--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "storage" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_writer_direction_uidx" ON "chat_writer" ("chatId","agentId");--> statement-breakpoint
ALTER TABLE "chat_writer" ADD CONSTRAINT "chat_writer_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_writer" ADD CONSTRAINT "chat_writer_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;