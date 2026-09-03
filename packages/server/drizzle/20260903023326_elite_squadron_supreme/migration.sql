DROP INDEX "swarmMember_active_worker_uidx";--> statement-breakpoint
ALTER TABLE "swarm" ADD COLUMN "organization_id" uuid;--> statement-breakpoint
ALTER TABLE "swarm" ADD COLUMN "visibility" text DEFAULT 'private' NOT NULL;--> statement-breakpoint
ALTER TABLE "swarm_member" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "swarm" ADD CONSTRAINT "swarm_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;