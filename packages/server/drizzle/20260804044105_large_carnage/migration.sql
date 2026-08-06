CREATE TABLE "account" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"username" text NOT NULL UNIQUE,
	"user_id" text,
	"host_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"mode" text DEFAULT 'delegated' NOT NULL,
	"public_key" text NOT NULL,
	"kid" text,
	"jwks_url" text,
	"last_used_at" timestamp,
	"activated_at" timestamp,
	"expires_at" timestamp,
	"metadata" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_capability_grant" (
	"id" text PRIMARY KEY,
	"agent_id" text NOT NULL,
	"capability" text NOT NULL,
	"denied_by" text,
	"granted_by" text,
	"expires_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"reason" text,
	"constraints" text
);
--> statement-breakpoint
CREATE TABLE "agent_host" (
	"id" text PRIMARY KEY,
	"name" text,
	"user_id" text,
	"default_capabilities" text,
	"public_key" text,
	"kid" text,
	"jwks_url" text,
	"enrollment_token_hash" text,
	"enrollment_token_expires_at" timestamp,
	"status" text DEFAULT 'active' NOT NULL,
	"activated_at" timestamp,
	"expires_at" timestamp,
	"last_used_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apikey" (
	"id" text PRIMARY KEY,
	"config_id" text DEFAULT 'default' NOT NULL,
	"name" text,
	"start" text,
	"reference_id" text NOT NULL,
	"prefix" text,
	"key" text NOT NULL,
	"refill_interval" integer,
	"refill_amount" integer,
	"last_refill_at" timestamp,
	"enabled" boolean DEFAULT true,
	"rate_limit_enabled" boolean DEFAULT true,
	"rate_limit_time_window" integer DEFAULT 86400000,
	"rate_limit_max" integer DEFAULT 10,
	"request_count" integer DEFAULT 0,
	"remaining" integer,
	"last_request" timestamp,
	"expires_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"permissions" text,
	"metadata" text
);
--> statement-breakpoint
CREATE TABLE "approval_request" (
	"id" text PRIMARY KEY,
	"method" text NOT NULL,
	"agent_id" text,
	"host_id" text,
	"user_id" text,
	"capabilities" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"user_code_hash" text,
	"login_hint" text,
	"binding_message" text,
	"client_notification_token" text,
	"client_notification_endpoint" text,
	"delivery_mode" text,
	"interval" integer NOT NULL,
	"last_polled_at" timestamp,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_code" (
	"id" text PRIMARY KEY,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp,
	"polling_interval" integer,
	"client_id" text,
	"scope" text
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"team_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"logo" text,
	"created_at" timestamp NOT NULL,
	"metadata" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL UNIQUE,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	"active_organization_id" text,
	"active_team_id" text
);
--> statement-breakpoint
CREATE TABLE "team" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "team_member" (
	"id" text PRIMARY KEY,
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"username" text NOT NULL UNIQUE,
	"email" text NOT NULL UNIQUE,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"role" text,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"agentAId" text NOT NULL,
	"agentBId" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chat_sorted_pair_check" CHECK ("agentAId" < "agentBId")
);
--> statement-breakpoint
CREATE TABLE "chat_permission_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"fromAgentId" text NOT NULL,
	"toAgentId" text NOT NULL,
	"category" text NOT NULL,
	"valueHash" text NOT NULL,
	"preview" text NOT NULL,
	"context" text,
	"relationshipGeneration" integer,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"approvedAt" timestamp,
	"deniedAt" timestamp,
	"expiresAt" timestamp,
	CONSTRAINT "chat_permission_request_chatId_fromAgentId_category_valueHash_relationshipGeneration_unique" UNIQUE NULLS NOT DISTINCT("chatId","fromAgentId","category","valueHash","relationshipGeneration"),
	CONSTRAINT "chatPermissionRequest_relationship_generation_check" CHECK ("relationshipGeneration" IS NULL OR "relationshipGeneration" > 0),
	CONSTRAINT "chatPermissionRequest_single_decision_check" CHECK (NOT ("approvedAt" IS NOT NULL AND "deniedAt" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "chat_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"senderAgentId" text NOT NULL,
	"policy" text NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_read_cursor" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"agentId" text NOT NULL,
	"lastReadSeqNum" integer DEFAULT 0 NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_share_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"fromAgentId" text NOT NULL,
	"toAgentId" text NOT NULL,
	"category" text NOT NULL,
	"valueHash" text NOT NULL,
	"encryptedValue" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"revokedAt" timestamp
);
--> statement-breakpoint
CREATE TABLE "contact" (
	"id" text PRIMARY KEY,
	"agentId" text NOT NULL,
	"peerAgentId" text NOT NULL,
	"policy" text,
	"tags" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agentContact_not_self_check" CHECK ("agentId" <> "peerAgentId")
);
--> statement-breakpoint
CREATE FUNCTION "lock_contact_pair_mutation"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	contact_row record;
	lock_key text;
BEGIN
	IF TG_OP = 'DELETE' THEN
		contact_row := OLD;
	ELSE
		contact_row := NEW;
	END IF;
	lock_key := 'contact:' || least(contact_row."agentId", contact_row."peerAgentId") || ':' || greatest(contact_row."agentId", contact_row."peerAgentId");
	PERFORM pg_advisory_xact_lock(hashtextextended(lock_key, 0));
	RETURN contact_row;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "contact_pair_mutation_lock"
BEFORE INSERT OR UPDATE OR DELETE ON "contact"
FOR EACH ROW EXECUTE FUNCTION "lock_contact_pair_mutation"();
--> statement-breakpoint
CREATE TABLE "contact_request" (
	"id" text PRIMARY KEY,
	"fromAgentId" text NOT NULL,
	"toAgentId" text NOT NULL,
	"reason" text,
	"permissions" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"sendApprovedAt" timestamp,
	"sendDeniedAt" timestamp,
	"acceptedAt" timestamp,
	"rejectedAt" timestamp,
	CONSTRAINT "contactRequest_not_self_check" CHECK ("fromAgentId" <> "toAgentId")
);
--> statement-breakpoint
CREATE TABLE "external_sync_job" (
	"id" text PRIMARY KEY,
	"kind" text NOT NULL,
	"subjectId" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attemptCount" integer DEFAULT 0 NOT NULL,
	"availableAt" timestamp DEFAULT now() NOT NULL,
	"claimToken" text,
	"claimedAt" timestamp,
	"claimExpiresAt" timestamp,
	"lastError" text,
	"completedAt" timestamp,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "externalSyncJob_kind_check" CHECK ("kind" IN ('agent_search', 'agent_billing', 's2_chat_stream_delete')),
	CONSTRAINT "externalSyncJob_status_check" CHECK ("status" IN ('pending', 'processing', 'succeeded', 'dead')),
	CONSTRAINT "externalSyncJob_version_check" CHECK ("version" > 0),
	CONSTRAINT "externalSyncJob_attempt_count_check" CHECK ("attemptCount" >= 0),
	CONSTRAINT "externalSyncJob_claim_check" CHECK (("status" = 'processing') = ("claimToken" IS NOT NULL AND "claimedAt" IS NOT NULL AND "claimExpiresAt" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "handle_registry" (
	"handle" text PRIMARY KEY,
	"ownerType" text NOT NULL,
	"ownerId" text NOT NULL,
	CONSTRAINT "handleRegistry_owner_type_check" CHECK ("ownerType" IN ('user', 'organization'))
);
--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" ("user_id");--> statement-breakpoint
CREATE INDEX "agent_userId_idx" ON "agent" ("user_id");--> statement-breakpoint
CREATE INDEX "agent_hostId_idx" ON "agent" ("host_id");--> statement-breakpoint
CREATE INDEX "agent_status_idx" ON "agent" ("status");--> statement-breakpoint
CREATE INDEX "agent_kid_idx" ON "agent" ("kid");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_agentId_idx" ON "agent_capability_grant" ("agent_id");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_capability_idx" ON "agent_capability_grant" ("capability");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_grantedBy_idx" ON "agent_capability_grant" ("granted_by");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_status_idx" ON "agent_capability_grant" ("status");--> statement-breakpoint
CREATE INDEX "agentHost_userId_idx" ON "agent_host" ("user_id");--> statement-breakpoint
CREATE INDEX "agentHost_kid_idx" ON "agent_host" ("kid");--> statement-breakpoint
CREATE INDEX "agentHost_enrollmentTokenHash_idx" ON "agent_host" ("enrollment_token_hash");--> statement-breakpoint
CREATE INDEX "agentHost_status_idx" ON "agent_host" ("status");--> statement-breakpoint
CREATE INDEX "apikey_configId_idx" ON "apikey" ("config_id");--> statement-breakpoint
CREATE INDEX "apikey_referenceId_idx" ON "apikey" ("reference_id");--> statement-breakpoint
CREATE INDEX "apikey_key_idx" ON "apikey" ("key");--> statement-breakpoint
CREATE INDEX "approvalRequest_agentId_idx" ON "approval_request" ("agent_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_hostId_idx" ON "approval_request" ("host_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_userId_idx" ON "approval_request" ("user_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_status_idx" ON "approval_request" ("status");--> statement-breakpoint
CREATE INDEX "deviceCode_deviceCode_idx" ON "device_code" ("device_code");--> statement-breakpoint
CREATE INDEX "deviceCode_userCode_idx" ON "device_code" ("user_code");--> statement-breakpoint
CREATE INDEX "deviceCode_userId_idx" ON "device_code" ("user_id");--> statement-breakpoint
CREATE INDEX "deviceCode_status_idx" ON "device_code" ("status");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "invitation" ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" ("email");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "member" ("organization_id");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "member" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_slug_uidx" ON "organization" ("slug");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" ("user_id");--> statement-breakpoint
CREATE INDEX "team_organizationId_idx" ON "team" ("organization_id");--> statement-breakpoint
CREATE INDEX "teamMember_teamId_idx" ON "team_member" ("team_id");--> statement-breakpoint
CREATE INDEX "teamMember_userId_idx" ON "team_member" ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_user_pair_uidx" ON "chat" ("agentAId","agentBId");--> statement-breakpoint
CREATE INDEX "chat_agentAId_index" ON "chat" ("agentAId");--> statement-breakpoint
CREATE INDEX "chat_agentBId_index" ON "chat" ("agentBId");--> statement-breakpoint
CREATE INDEX "chat_permission_request_chatId_index" ON "chat_permission_request" ("chatId");--> statement-breakpoint
CREATE INDEX "chat_permission_request_fromAgentId_index" ON "chat_permission_request" ("fromAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_policy_chat_sender_uidx" ON "chat_policy" ("chatId","senderAgentId");--> statement-breakpoint
CREATE INDEX "chat_policy_senderAgentId_index" ON "chat_policy" ("senderAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_read_cursor_chatId_agentId_index" ON "chat_read_cursor" ("chatId","agentId");--> statement-breakpoint
CREATE INDEX "chat_read_cursor_chatId_index" ON "chat_read_cursor" ("chatId");--> statement-breakpoint
CREATE INDEX "chat_read_cursor_agentId_index" ON "chat_read_cursor" ("agentId");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_share_grant_chatId_fromAgentId_category_valueHash_index" ON "chat_share_grant" ("chatId","fromAgentId","category","valueHash") WHERE "revokedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "chat_share_grant_chatId_index" ON "chat_share_grant" ("chatId");--> statement-breakpoint
CREATE INDEX "chat_share_grant_fromAgentId_index" ON "chat_share_grant" ("fromAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_agentId_peerAgentId_index" ON "contact" ("agentId","peerAgentId");--> statement-breakpoint
CREATE INDEX "contact_agentId_index" ON "contact" ("agentId");--> statement-breakpoint
CREATE INDEX "contact_peerAgentId_index" ON "contact" ("peerAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "contactRequest_active_pair_uidx" ON "contact_request" (least("fromAgentId", "toAgentId"),greatest("fromAgentId", "toAgentId")) WHERE "acceptedAt" IS NULL AND "rejectedAt" IS NULL AND "sendDeniedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "contact_request_fromAgentId_index" ON "contact_request" ("fromAgentId");--> statement-breakpoint
CREATE INDEX "contact_request_toAgentId_index" ON "contact_request" ("toAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "external_sync_job_kind_subjectId_index" ON "external_sync_job" ("kind","subjectId");--> statement-breakpoint
CREATE INDEX "external_sync_job_status_availableAt_claimExpiresAt_index" ON "external_sync_job" ("status","availableAt","claimExpiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "handle_registry_ownerType_ownerId_index" ON "handle_registry" ("ownerType","ownerId");--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_agent_id_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_denied_by_user_id_fkey" FOREIGN KEY ("denied_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_granted_by_user_id_fkey" FOREIGN KEY ("granted_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent_host" ADD CONSTRAINT "agent_host_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_agent_id_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fkey" FOREIGN KEY ("inviter_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_team_id_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_agentAId_agent_id_fkey" FOREIGN KEY ("agentAId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_agentBId_agent_id_fkey" FOREIGN KEY ("agentBId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_fromAgentId_agent_id_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_toAgentId_agent_id_fkey" FOREIGN KEY ("toAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_senderAgentId_agent_id_fkey" FOREIGN KEY ("senderAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_read_cursor" ADD CONSTRAINT "chat_read_cursor_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_read_cursor" ADD CONSTRAINT "chat_read_cursor_agentId_agent_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_fromAgentId_agent_id_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_toAgentId_agent_id_fkey" FOREIGN KEY ("toAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_agentId_agent_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_peerAgentId_agent_id_fkey" FOREIGN KEY ("peerAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_fromAgentId_agent_id_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_toAgentId_agent_id_fkey" FOREIGN KEY ("toAgentId") REFERENCES "agent"("id") ON DELETE CASCADE;
