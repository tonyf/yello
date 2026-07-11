ALTER TABLE "agent_contact" DROP CONSTRAINT "agent_contact_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_runtime_link" DROP CONSTRAINT "agent_runtime_link_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_webhook_delivery_attempt" DROP CONSTRAINT "agent_webhook_delivery_attempt_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_webhook_endpoint" DROP CONSTRAINT "agent_webhook_endpoint_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "friend_request" DROP CONSTRAINT "friend_request_organization_id_organization_id_fk";
--> statement-breakpoint
DROP INDEX "agentContact_org_agent_contact_uidx";--> statement-breakpoint
DROP INDEX "agentRuntimeLink_organizationId_idx";--> statement-breakpoint
DROP INDEX "agentWebhookDelivery_org_chat_idx";--> statement-breakpoint
DROP INDEX "agentWebhookEndpoint_organizationId_idx";--> statement-breakpoint
DROP INDEX "friendRequest_organizationId_idx";--> statement-breakpoint
-- The legacy uniqueness key included organization_id, so the same contact pair
-- could exist once per organization. Keep the most recently created policy
-- before enforcing the owner-model global key.
WITH "ranked_agent_contacts" AS (
	SELECT
		"id",
		row_number() OVER (
			PARTITION BY "agent_user_id", "contact_user_id"
			ORDER BY "created_at" DESC, "id" DESC
		) AS "row_number"
	FROM "agent_contact"
)
DELETE FROM "agent_contact"
USING "ranked_agent_contacts"
WHERE "agent_contact"."id" = "ranked_agent_contacts"."id"
	AND "ranked_agent_contacts"."row_number" > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "agentContact_agent_contact_uidx" ON "agent_contact" USING btree ("agent_user_id","contact_user_id");--> statement-breakpoint
CREATE INDEX "agentWebhookDelivery_chatId_idx" ON "agent_webhook_delivery_attempt" USING btree ("chat_id");--> statement-breakpoint
-- Preserve the legacy values as a rollback-inspection aid, but make them
-- nullable because new code never writes or authorizes from these columns.
ALTER TABLE "agent_contact" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runtime_link" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_webhook_delivery_attempt" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_webhook_endpoint" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "friend_request" ALTER COLUMN "organization_id" DROP NOT NULL;
