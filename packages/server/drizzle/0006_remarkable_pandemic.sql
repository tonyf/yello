ALTER TABLE "chat" DROP CONSTRAINT "chat_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "chat_message_rejection" DROP CONSTRAINT "chat_message_rejection_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "chat_permission_request" DROP CONSTRAINT "chat_permission_request_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "chat_policy" DROP CONSTRAINT "chat_policy_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "chat_share_grant" DROP CONSTRAINT "chat_share_grant_organization_id_organization_id_fk";
--> statement-breakpoint
DROP INDEX "chat_org_user_pair_idx";--> statement-breakpoint
DROP INDEX "chat_organizationId_idx";--> statement-breakpoint
CREATE INDEX "chat_user_pair_idx" ON "chat" USING btree ("user_a_id","user_b_id");--> statement-breakpoint
ALTER TABLE "chat" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "chat_message_rejection" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "chat_permission_request" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "chat_policy" DROP COLUMN "organization_id";--> statement-breakpoint
ALTER TABLE "chat_share_grant" DROP COLUMN "organization_id";