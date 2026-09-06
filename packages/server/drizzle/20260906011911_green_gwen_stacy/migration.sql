CREATE TABLE "swarm_brief" (
	"swarmId" uuid PRIMARY KEY,
	"body" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"author" text NOT NULL,
	"audience" uuid[] NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "swarm_invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"swarmId" uuid NOT NULL,
	"fromUserId" uuid NOT NULL,
	"toUserId" uuid NOT NULL,
	"agentProfileId" uuid NOT NULL,
	"proposedByAgentId" uuid,
	"status" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "swarm_notification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"swarmId" uuid NOT NULL,
	"recipientUserId" uuid NOT NULL,
	"recipientAgentId" uuid,
	"kind" text NOT NULL,
	"postId" uuid,
	"actor" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"readAt" timestamp
);
--> statement-breakpoint
CREATE TABLE "swarm_post" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"swarmId" uuid NOT NULL,
	"parentId" uuid,
	"authorUserId" uuid,
	"authorAgentId" uuid,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"audience" uuid[] NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "swarm_invitation_recipient_idx" ON "swarm_invitation" ("toUserId","status");--> statement-breakpoint
CREATE INDEX "swarm_invitation_sender_idx" ON "swarm_invitation" ("fromUserId","status");--> statement-breakpoint
CREATE INDEX "swarm_notification_inbox_idx" ON "swarm_notification" ("recipientUserId","recipientAgentId","createdAt" DESC NULLS LAST) WHERE "readAt" IS NULL;--> statement-breakpoint
CREATE INDEX "swarm_post_feed_idx" ON "swarm_post" ("swarmId","parentId","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "swarm_brief" ADD CONSTRAINT "swarm_brief_swarmId_swarm_id_fkey" FOREIGN KEY ("swarmId") REFERENCES "swarm"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_invitation" ADD CONSTRAINT "swarm_invitation_swarmId_swarm_id_fkey" FOREIGN KEY ("swarmId") REFERENCES "swarm"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_invitation" ADD CONSTRAINT "swarm_invitation_fromUserId_user_id_fkey" FOREIGN KEY ("fromUserId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_invitation" ADD CONSTRAINT "swarm_invitation_toUserId_user_id_fkey" FOREIGN KEY ("toUserId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_invitation" ADD CONSTRAINT "swarm_invitation_agentProfileId_agent_profile_id_fkey" FOREIGN KEY ("agentProfileId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_invitation" ADD CONSTRAINT "swarm_invitation_proposedByAgentId_agent_profile_id_fkey" FOREIGN KEY ("proposedByAgentId") REFERENCES "agent_profile"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "swarm_notification" ADD CONSTRAINT "swarm_notification_swarmId_swarm_id_fkey" FOREIGN KEY ("swarmId") REFERENCES "swarm"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_notification" ADD CONSTRAINT "swarm_notification_recipientUserId_user_id_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_notification" ADD CONSTRAINT "swarm_notification_recipientAgentId_agent_profile_id_fkey" FOREIGN KEY ("recipientAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_notification" ADD CONSTRAINT "swarm_notification_postId_swarm_post_id_fkey" FOREIGN KEY ("postId") REFERENCES "swarm_post"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_post" ADD CONSTRAINT "swarm_post_swarmId_swarm_id_fkey" FOREIGN KEY ("swarmId") REFERENCES "swarm"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_post" ADD CONSTRAINT "swarm_post_parentId_swarm_post_id_fkey" FOREIGN KEY ("parentId") REFERENCES "swarm_post"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_post" ADD CONSTRAINT "swarm_post_authorUserId_user_id_fkey" FOREIGN KEY ("authorUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "swarm_post" ADD CONSTRAINT "swarm_post_authorAgentId_agent_profile_id_fkey" FOREIGN KEY ("authorAgentId") REFERENCES "agent_profile"("id") ON DELETE SET NULL;