CREATE TABLE "swarm_notification_read" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"sourceId" uuid NOT NULL,
	"notificationId" uuid NOT NULL,
	"recipientKey" text NOT NULL,
	"readAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "swarm_notification_read_recipient_uidx" ON "swarm_notification_read" ("sourceId","recipientKey","notificationId");--> statement-breakpoint
ALTER TABLE "swarm_notification_read" ADD CONSTRAINT "swarm_notification_read_sourceId_conversation_source_id_fkey" FOREIGN KEY ("sourceId") REFERENCES "conversation_source"("id") ON DELETE CASCADE;