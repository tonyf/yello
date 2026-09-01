CREATE TABLE "account" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"issuer" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_auth" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"name" text NOT NULL,
	"user_id" uuid,
	"host_id" uuid NOT NULL,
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
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"agent_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"denied_by" uuid,
	"granted_by" uuid,
	"expires_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"reason" text,
	"constraints" text
);
--> statement-breakpoint
CREATE TABLE "agent_host" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"name" text,
	"user_id" uuid,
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
CREATE TABLE "agent_profile" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"name" text NOT NULL,
	"username" text NOT NULL UNIQUE,
	"description" text,
	"image" text,
	"is_public" boolean DEFAULT false NOT NULL,
	"kind" text DEFAULT 'ephemeral' NOT NULL,
	"user_id" uuid NOT NULL,
	"organization_id" uuid,
	"agent_auth_id" uuid UNIQUE,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_request" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"method" text NOT NULL,
	"agent_id" uuid,
	"host_id" uuid,
	"user_id" uuid,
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
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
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
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"organization_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"team_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"inviter_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"name" text NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"logo" text,
	"created_at" timestamp NOT NULL,
	"metadata" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL UNIQUE,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	"impersonated_by" text,
	"active_organization_id" text,
	"active_team_id" text
);
--> statement-breakpoint
CREATE TABLE "team" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"name" text NOT NULL,
	"member_count" integer DEFAULT 0 NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "team_member" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"membership_key" text UNIQUE,
	"created_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"public" boolean DEFAULT false,
	"role" text,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp,
	"username" text UNIQUE,
	"display_username" text
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"agentAId" uuid NOT NULL,
	"agentBId" uuid NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chat_sorted_pair_check" CHECK ("agentAId" < "agentBId")
);
--> statement-breakpoint
CREATE TABLE "chat_permission_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"fromAgentId" uuid NOT NULL,
	"toAgentId" uuid NOT NULL,
	"category" text NOT NULL,
	"valueHash" text NOT NULL,
	"preview" text NOT NULL,
	"context" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"approvedAt" timestamp,
	"deniedAt" timestamp,
	"expiresAt" timestamp,
	"status" text GENERATED ALWAYS AS (
							CASE
								WHEN "chat_permission_request"."approvedAt" IS NOT NULL THEN 'approved'
								WHEN "chat_permission_request"."deniedAt" IS NOT NULL THEN 'denied'
								ELSE 'pending'
							END
						) STORED,
	CONSTRAINT "chat_permission_request_chatId_fromAgentId_category_valueHash_unique" UNIQUE("chatId","fromAgentId","category","valueHash"),
	CONSTRAINT "chatPermissionRequest_single_decision_check" CHECK (
					NOT (
						"approvedAt" IS NOT NULL
						AND "deniedAt" IS NOT NULL
					)
				)
);
--> statement-breakpoint
CREATE TABLE "chat_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"senderAgentId" uuid NOT NULL,
	"policy" jsonb NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_read_cursor" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"agentId" uuid NOT NULL,
	"lastReadSeqNum" integer DEFAULT 0 NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_share_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"fromAgentId" uuid NOT NULL,
	"toAgentId" uuid NOT NULL,
	"category" text NOT NULL,
	"valueHash" text NOT NULL,
	"encryptedValue" text,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"revokedAt" timestamp
);
--> statement-breakpoint
CREATE TABLE "connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"userAId" uuid NOT NULL,
	"userBId" uuid NOT NULL,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "connection_sorted_pair_check" CHECK ("userAId" < "userBId")
);
--> statement-breakpoint
CREATE TABLE "connection_preference" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"userId" uuid NOT NULL,
	"peerUserId" uuid NOT NULL,
	"policy" jsonb,
	"tags" text[],
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "connectionPreference_not_self_check" CHECK ("userId" <> "peerUserId")
);
--> statement-breakpoint
CREATE TABLE "connection_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"fromUserId" uuid NOT NULL,
	"toUserId" uuid NOT NULL,
	"proposedByAgentId" uuid,
	"reason" text,
	"policy" jsonb,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"sendApprovedAt" timestamp,
	"sendDeniedAt" timestamp,
	"acceptedAt" timestamp,
	"rejectedAt" timestamp,
	"status" text GENERATED ALWAYS AS (
					CASE
						WHEN "connection_request"."acceptedAt" IS NOT NULL THEN 'accepted'
						WHEN "connection_request"."rejectedAt" IS NOT NULL THEN 'rejected'
						WHEN "connection_request"."sendDeniedAt" IS NOT NULL THEN 'send_denied'
						WHEN "connection_request"."sendApprovedAt" IS NOT NULL THEN 'pending'
						ELSE 'pending_send_approval'
					END
				) STORED,
	CONSTRAINT "connectionRequest_not_self_check" CHECK ("fromUserId" <> "toUserId")
);
--> statement-breakpoint
CREATE TABLE "handle_registry" (
	"handle" text PRIMARY KEY,
	"ownerType" text NOT NULL,
	"ownerId" uuid NOT NULL,
	CONSTRAINT "handleRegistry_owner_type_check" CHECK ("ownerType" IN ('user', 'organization'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "account_issuer_accountId_uidx" ON "account" ("issuer","account_id");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" ("user_id");--> statement-breakpoint
CREATE INDEX "agentAuth_userId_idx" ON "agent_auth" ("user_id");--> statement-breakpoint
CREATE INDEX "agentAuth_hostId_idx" ON "agent_auth" ("host_id");--> statement-breakpoint
CREATE INDEX "agentAuth_status_idx" ON "agent_auth" ("status");--> statement-breakpoint
CREATE INDEX "agentAuth_kid_idx" ON "agent_auth" ("kid");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_agentId_idx" ON "agent_capability_grant" ("agent_id");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_capability_idx" ON "agent_capability_grant" ("capability");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_grantedBy_idx" ON "agent_capability_grant" ("granted_by");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_status_idx" ON "agent_capability_grant" ("status");--> statement-breakpoint
CREATE INDEX "agentHost_userId_idx" ON "agent_host" ("user_id");--> statement-breakpoint
CREATE INDEX "agentHost_kid_idx" ON "agent_host" ("kid");--> statement-breakpoint
CREATE INDEX "agentHost_enrollmentTokenHash_idx" ON "agent_host" ("enrollment_token_hash");--> statement-breakpoint
CREATE INDEX "agentHost_status_idx" ON "agent_host" ("status");--> statement-breakpoint
CREATE INDEX "agentProfile_userId_idx" ON "agent_profile" ("user_id");--> statement-breakpoint
CREATE INDEX "agentProfile_organizationId_idx" ON "agent_profile" ("organization_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_agentId_idx" ON "approval_request" ("agent_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_hostId_idx" ON "approval_request" ("host_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_userId_idx" ON "approval_request" ("user_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_status_idx" ON "approval_request" ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_deviceCode_uidx" ON "device_code" ("device_code");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_userCode_uidx" ON "device_code" ("user_code");--> statement-breakpoint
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
CREATE UNIQUE INDEX "chat_agent_pair_uidx" ON "chat" ("agentAId","agentBId");--> statement-breakpoint
CREATE INDEX "chat_agentAId_idx" ON "chat" ("agentAId");--> statement-breakpoint
CREATE INDEX "chat_agentBId_idx" ON "chat" ("agentBId");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_chatId_idx" ON "chat_permission_request" ("chatId");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_fromAgentId_idx" ON "chat_permission_request" ("fromAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_policy_chat_sender_uidx" ON "chat_policy" ("chatId","senderAgentId");--> statement-breakpoint
CREATE INDEX "chat_policy_senderAgentId_index" ON "chat_policy" ("senderAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_read_cursor_chatId_agentId_index" ON "chat_read_cursor" ("chatId","agentId");--> statement-breakpoint
CREATE INDEX "chat_read_cursor_chatId_index" ON "chat_read_cursor" ("chatId");--> statement-breakpoint
CREATE INDEX "chat_read_cursor_agentId_index" ON "chat_read_cursor" ("agentId");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_share_grant_chatId_fromAgentId_category_valueHash_index" ON "chat_share_grant" ("chatId","fromAgentId","category","valueHash") WHERE "revokedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "chat_share_grant_chatId_index" ON "chat_share_grant" ("chatId");--> statement-breakpoint
CREATE INDEX "chat_share_grant_fromAgentId_index" ON "chat_share_grant" ("fromAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "connection_user_pair_uidx" ON "connection" ("userAId","userBId");--> statement-breakpoint
CREATE INDEX "connection_userAId_idx" ON "connection" ("userAId");--> statement-breakpoint
CREATE INDEX "connection_userBId_idx" ON "connection" ("userBId");--> statement-breakpoint
CREATE UNIQUE INDEX "connectionPreference_user_peer_uidx" ON "connection_preference" ("userId","peerUserId");--> statement-breakpoint
CREATE INDEX "connectionPreference_userId_idx" ON "connection_preference" ("userId");--> statement-breakpoint
CREATE UNIQUE INDEX "connectionRequest_active_pair_uidx" ON "connection_request" (least("fromUserId", "toUserId"),greatest("fromUserId", "toUserId")) WHERE "status" IN ('pending_send_approval', 'pending');--> statement-breakpoint
CREATE INDEX "connectionRequest_fromUserId_idx" ON "connection_request" ("fromUserId");--> statement-breakpoint
CREATE INDEX "connectionRequest_toUserId_idx" ON "connection_request" ("toUserId");--> statement-breakpoint
CREATE INDEX "connectionRequest_proposedByAgentId_idx" ON "connection_request" ("proposedByAgentId");--> statement-breakpoint
CREATE UNIQUE INDEX "handle_registry_ownerType_ownerId_index" ON "handle_registry" ("ownerType","ownerId");--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_auth" ADD CONSTRAINT "agent_auth_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_auth" ADD CONSTRAINT "agent_auth_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_agent_id_agent_auth_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_auth"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_denied_by_user_id_fkey" FOREIGN KEY ("denied_by") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_granted_by_user_id_fkey" FOREIGN KEY ("granted_by") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_host" ADD CONSTRAINT "agent_host_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD CONSTRAINT "agent_profile_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD CONSTRAINT "agent_profile_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD CONSTRAINT "agent_profile_agent_auth_id_agent_auth_id_fkey" FOREIGN KEY ("agent_auth_id") REFERENCES "agent_auth"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_agent_id_agent_auth_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_auth"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fkey" FOREIGN KEY ("inviter_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_team_id_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_agentAId_agent_profile_id_fkey" FOREIGN KEY ("agentAId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_agentBId_agent_profile_id_fkey" FOREIGN KEY ("agentBId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_fromAgentId_agent_profile_id_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_toAgentId_agent_profile_id_fkey" FOREIGN KEY ("toAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_senderAgentId_agent_profile_id_fkey" FOREIGN KEY ("senderAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_read_cursor" ADD CONSTRAINT "chat_read_cursor_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_read_cursor" ADD CONSTRAINT "chat_read_cursor_agentId_agent_profile_id_fkey" FOREIGN KEY ("agentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_fromAgentId_agent_profile_id_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_toAgentId_agent_profile_id_fkey" FOREIGN KEY ("toAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_userAId_user_id_fkey" FOREIGN KEY ("userAId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_userBId_user_id_fkey" FOREIGN KEY ("userBId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_preference" ADD CONSTRAINT "connection_preference_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_preference" ADD CONSTRAINT "connection_preference_peerUserId_user_id_fkey" FOREIGN KEY ("peerUserId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_request" ADD CONSTRAINT "connection_request_fromUserId_user_id_fkey" FOREIGN KEY ("fromUserId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_request" ADD CONSTRAINT "connection_request_toUserId_user_id_fkey" FOREIGN KEY ("toUserId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_request" ADD CONSTRAINT "connection_request_proposedByAgentId_agent_profile_id_fkey" FOREIGN KEY ("proposedByAgentId") REFERENCES "agent_profile"("id") ON DELETE SET NULL;