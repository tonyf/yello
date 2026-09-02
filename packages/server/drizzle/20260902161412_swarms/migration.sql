CREATE TABLE "swarm" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "swarm_member" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"swarm_id" uuid NOT NULL,
	"agent_profile_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"role" text NOT NULL,
	"created_by_swarm" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	"removed_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "agent_profile" DROP CONSTRAINT "agent_profile_username_key";--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "retired_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "agentProfile_userId_username_uidx" ON "agent_profile" ("user_id","username");--> statement-breakpoint
CREATE UNIQUE INDEX "swarm_owner_active_name_uidx" ON "swarm" ("owner_user_id","name") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "swarm_ownerUserId_idx" ON "swarm" ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "swarmMember_swarm_agent_uidx" ON "swarm_member" ("swarm_id","agent_profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "swarmMember_active_worker_uidx" ON "swarm_member" ("agent_profile_id") WHERE "kind" = 'worker' AND "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "swarmMember_swarm_active_role_uidx" ON "swarm_member" ("swarm_id","role") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "swarmMember_agentProfileId_idx" ON "swarm_member" ("agent_profile_id");--> statement-breakpoint
CREATE INDEX "swarmMember_swarmId_idx" ON "swarm_member" ("swarm_id");--> statement-breakpoint
ALTER TABLE "swarm" ADD CONSTRAINT "swarm_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm" ADD CONSTRAINT "swarm_created_by_agent_profile_id_fkey" FOREIGN KEY ("created_by") REFERENCES "agent_profile"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "swarm_member" ADD CONSTRAINT "swarm_member_swarm_id_swarm_id_fkey" FOREIGN KEY ("swarm_id") REFERENCES "swarm"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_member" ADD CONSTRAINT "swarm_member_agent_profile_id_agent_profile_id_fkey" FOREIGN KEY ("agent_profile_id") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "swarm_member" ADD CONSTRAINT "swarm_member_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;