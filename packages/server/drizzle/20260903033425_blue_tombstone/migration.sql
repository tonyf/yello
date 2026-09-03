DROP INDEX "swarmMember_swarm_active_role_uidx";--> statement-breakpoint
ALTER TABLE "swarm_member" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "swarm_member" DROP COLUMN "created_by_swarm";