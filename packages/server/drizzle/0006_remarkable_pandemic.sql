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
-- Rollback-inspection bridge; see migration 0005. New code leaves these
-- nullable legacy columns empty and never derives authorization from them.
ALTER TABLE "chat" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_policy" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ALTER COLUMN "organization_id" DROP NOT NULL;
