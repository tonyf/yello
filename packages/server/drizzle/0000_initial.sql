CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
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
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	"active_organization_id" text,
	"active_team_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "team" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "team_member" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"role" text,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp,
	"agent_auth_id" text,
	"agent_description" text,
	"username" text NOT NULL,
	"is_public" boolean,
	CONSTRAINT "user_email_unique" UNIQUE("email"),
	CONSTRAINT "user_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_signup_invite" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by_user_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"accepted_by_user_id" text,
	"accepted_at" timestamp,
	"reserved_by" text,
	"reserved_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "agent_contact" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_user_id" text NOT NULL,
	"contact_user_id" text NOT NULL,
	"policy" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_relationship" (
	"id" text PRIMARY KEY NOT NULL,
	"user_a_id" text NOT NULL,
	"user_b_id" text NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'removed' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "contactRelationship_sorted_pair_check" CHECK ("contact_relationship"."user_a_id" < "contact_relationship"."user_b_id"),
	CONSTRAINT "contactRelationship_generation_check" CHECK ("contact_relationship"."generation" >= 0),
	CONSTRAINT "contactRelationship_status_check" CHECK ("contact_relationship"."status" IN ('active', 'removing', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "contact_relationship_mutation" (
	"id" text PRIMARY KEY NOT NULL,
	"relationship_id" text NOT NULL,
	"generation" integer NOT NULL,
	"operation" text NOT NULL,
	"operation_ref" text NOT NULL,
	"process_boot_id" text NOT NULL,
	"process_id" text NOT NULL,
	"process_started_at" timestamp NOT NULL,
	"server_instance_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "contactRelationshipMutation_generation_check" CHECK ("contact_relationship_mutation"."generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "chat_participant_mutation" (
	"id" text PRIMARY KEY NOT NULL,
	"user_a_id" text NOT NULL,
	"user_b_id" text NOT NULL,
	"operation" text NOT NULL,
	"operation_ref" text NOT NULL,
	"process_boot_id" text NOT NULL,
	"process_id" text NOT NULL,
	"process_started_at" timestamp NOT NULL,
	"server_instance_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chatParticipantMutation_sorted_pair_check" CHECK ("chat_participant_mutation"."user_a_id" < "chat_participant_mutation"."user_b_id")
);
--> statement-breakpoint
CREATE TABLE "agent_ownership" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_user_id" text NOT NULL,
	"owner_type" text NOT NULL,
	"owner_user_id" text,
	"owner_org_id" text,
	"team_id" text,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agentOwnership_owner_scope_check" CHECK (("agent_ownership"."owner_type" = 'user' AND "agent_ownership"."owner_user_id" IS NOT NULL AND "agent_ownership"."owner_org_id" IS NULL) OR ("agent_ownership"."owner_type" = 'organization' AND "agent_ownership"."owner_org_id" IS NOT NULL AND "agent_ownership"."owner_user_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "agent_runtime_link" (
	"id" text PRIMARY KEY NOT NULL,
	"yello_agent_user_id" text NOT NULL,
	"auth_agent_id" text NOT NULL,
	"auth_host_id" text NOT NULL,
	"approval_request_id" text NOT NULL,
	"approved_by_user_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"claim_token" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp,
	CONSTRAINT "agentRuntimeLink_status_check" CHECK ("agent_runtime_link"."status" in ('pending', 'approving', 'active', 'revoked')),
	CONSTRAINT "agentRuntimeLink_claimToken_check" CHECK (("agent_runtime_link"."status" = 'approving') = ("agent_runtime_link"."claim_token" is not null)),
	CONSTRAINT "agentRuntimeLink_revokedAt_check" CHECK (("agent_runtime_link"."status" = 'revoked') = ("agent_runtime_link"."revoked_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_visibility_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_user_id" text NOT NULL,
	"audience_org_id" text NOT NULL,
	"granted_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_webhook_delivery_attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"endpoint_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"message_id" text NOT NULL,
	"target_agent_user_id" text NOT NULL,
	"payload" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"claim_token" text,
	"claim_expires_at" timestamp,
	"last_error" text,
	"response_status" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"delivered_at" timestamp,
	CONSTRAINT "agentWebhookDelivery_claim_check" CHECK (("agent_webhook_delivery_attempt"."claim_token" is null and "agent_webhook_delivery_attempt"."claim_expires_at" is null) or ("agent_webhook_delivery_attempt"."claim_token" is not null and "agent_webhook_delivery_attempt"."claim_expires_at" is not null and "agent_webhook_delivery_attempt"."status" in ('pending', 'failed')))
);
--> statement-breakpoint
CREATE TABLE "agent_webhook_endpoint" (
	"id" text PRIMARY KEY NOT NULL,
	"yello_agent_user_id" text NOT NULL,
	"url" text NOT NULL,
	"delivery_mode" text DEFAULT 'webhook' NOT NULL,
	"signing_secret" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "chat" (
	"id" text PRIMARY KEY NOT NULL,
	"user_a_id" text NOT NULL,
	"user_b_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_send_intent" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"author_user_id" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"client_message_id" text NOT NULL,
	"original_content_hash" text NOT NULL,
	"message_payload" text NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"expected_s2_seq_num" integer NOT NULL,
	"relationship_generation" integer,
	"append_start_seq_num" integer,
	"append_start_timestamp" timestamp,
	"append_end_seq_num" integer,
	"append_end_timestamp" timestamp,
	"append_tail_seq_num" integer,
	"append_tail_timestamp" timestamp,
	"webhook_enqueued_count" integer,
	"last_error" text,
	"last_attempt_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp,
	CONSTRAINT "chatSendIntent_status_check" CHECK ("chat_send_intent"."status" in ('prepared', 'appended', 'completed')),
	CONSTRAINT "chatSendIntent_relationship_generation_check" CHECK ("chat_send_intent"."relationship_generation" is null or "chat_send_intent"."relationship_generation" > 0),
	CONSTRAINT "chatSendIntent_append_state_check" CHECK (("chat_send_intent"."status" = 'prepared' and "chat_send_intent"."append_start_seq_num" is null and "chat_send_intent"."append_start_timestamp" is null and "chat_send_intent"."append_end_seq_num" is null and "chat_send_intent"."append_end_timestamp" is null and "chat_send_intent"."append_tail_seq_num" is null and "chat_send_intent"."append_tail_timestamp" is null) or ("chat_send_intent"."status" in ('appended', 'completed') and "chat_send_intent"."append_start_seq_num" is not null and "chat_send_intent"."append_start_timestamp" is not null and "chat_send_intent"."append_end_seq_num" is not null and "chat_send_intent"."append_end_timestamp" is not null and "chat_send_intent"."append_tail_seq_num" is not null and "chat_send_intent"."append_tail_timestamp" is not null)),
	CONSTRAINT "chatSendIntent_completion_state_check" CHECK (("chat_send_intent"."status" = 'completed' and "chat_send_intent"."webhook_enqueued_count" is not null and "chat_send_intent"."completed_at" is not null) or ("chat_send_intent"."status" <> 'completed' and "chat_send_intent"."webhook_enqueued_count" is null and "chat_send_intent"."completed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_message_rejection" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"author_user_id" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"client_message_id" text,
	"reason" text NOT NULL,
	"categories" text,
	"permission_request_ids" text,
	"detail" text,
	"redacted_content" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_permission_request" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"agent_user_id" text NOT NULL,
	"contact_user_id" text NOT NULL,
	"kind" text DEFAULT 'pii' NOT NULL,
	"category" text NOT NULL,
	"value_hash" text NOT NULL,
	"preview" text NOT NULL,
	"context" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"relationship_generation" integer,
	"requested_by_user_id" text,
	"decided_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp,
	"expires_at" timestamp,
	CONSTRAINT "chatPermissionRequest_chat_agent_category_value_generation_uidx" UNIQUE NULLS NOT DISTINCT("chat_id","agent_user_id","category","value_hash","relationship_generation"),
	CONSTRAINT "chatPermissionRequest_relationship_generation_check" CHECK ("chat_permission_request"."relationship_generation" is null or "chat_permission_request"."relationship_generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "chat_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"sender_user_id" text NOT NULL,
	"policy" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_read_cursor" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"user_id" text NOT NULL,
	"last_read_seq_num" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_share_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"agent_user_id" text NOT NULL,
	"contact_user_id" text NOT NULL,
	"category" text NOT NULL,
	"value_hash" text NOT NULL,
	"encrypted_value" text,
	"granted_by_user_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "contact_request" (
	"id" text PRIMARY KEY NOT NULL,
	"source_agent_user_id" text NOT NULL,
	"target_agent_user_id" text NOT NULL,
	"reason" text,
	"permissions" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by_user_id" text,
	"send_approved_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"send_approved_at" timestamp,
	"denied_at" timestamp,
	"responded_at" timestamp,
	"removed_at" timestamp,
	"removed_by_user_id" text
);
--> statement-breakpoint
CREATE TABLE "handle_registry" (
	"handle" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	CONSTRAINT "handleRegistry_owner_type_check" CHECK ("handle_registry"."owner_type" IN ('user', 'organization'))
);
--> statement-breakpoint
CREATE TABLE "external_sync_job" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp DEFAULT now() NOT NULL,
	"claim_token" text,
	"claimed_at" timestamp,
	"claim_expires_at" timestamp,
	"last_error" text,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "externalSyncJob_kind_check" CHECK ("external_sync_job"."kind" IN ('agent_search', 'agent_billing', 's2_chat_stream_delete')),
	CONSTRAINT "externalSyncJob_status_check" CHECK ("external_sync_job"."status" IN ('pending', 'processing', 'succeeded', 'dead')),
	CONSTRAINT "externalSyncJob_version_check" CHECK ("external_sync_job"."version" > 0),
	CONSTRAINT "externalSyncJob_attempt_count_check" CHECK ("external_sync_job"."attempt_count" >= 0),
	CONSTRAINT "externalSyncJob_claim_check" CHECK (("external_sync_job"."status" = 'processing') = ("external_sync_job"."claim_token" IS NOT NULL AND "external_sync_job"."claimed_at" IS NOT NULL AND "external_sync_job"."claim_expires_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "parent_agent_deletion" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"status" text DEFAULT 'draining' NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "parentAgentDeletion_owner_type_check" CHECK ("parent_agent_deletion"."owner_type" IN ('user', 'organization')),
	CONSTRAINT "parentAgentDeletion_status_check" CHECK ("parent_agent_deletion"."status" IN ('draining', 'ready'))
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_host_id_agent_host_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."agent_host"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_denied_by_user_id_fk" FOREIGN KEY ("denied_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_capability_grant" ADD CONSTRAINT "agent_capability_grant_granted_by_user_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_host" ADD CONSTRAINT "agent_host_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_host_id_agent_host_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."agent_host"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_signup_invite" ADD CONSTRAINT "account_signup_invite_invited_by_user_id_user_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_signup_invite" ADD CONSTRAINT "account_signup_invite_accepted_by_user_id_user_id_fk" FOREIGN KEY ("accepted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_contact" ADD CONSTRAINT "agent_contact_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_contact" ADD CONSTRAINT "agent_contact_contact_user_id_user_id_fk" FOREIGN KEY ("contact_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_relationship" ADD CONSTRAINT "contact_relationship_user_a_id_user_id_fk" FOREIGN KEY ("user_a_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_relationship" ADD CONSTRAINT "contact_relationship_user_b_id_user_id_fk" FOREIGN KEY ("user_b_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_owner_org_id_organization_id_fk" FOREIGN KEY ("owner_org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runtime_link" ADD CONSTRAINT "agent_runtime_link_yello_agent_user_id_user_id_fk" FOREIGN KEY ("yello_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runtime_link" ADD CONSTRAINT "agent_runtime_link_auth_agent_id_agent_id_fk" FOREIGN KEY ("auth_agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runtime_link" ADD CONSTRAINT "agent_runtime_link_auth_host_id_agent_host_id_fk" FOREIGN KEY ("auth_host_id") REFERENCES "public"."agent_host"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runtime_link" ADD CONSTRAINT "agent_runtime_link_approved_by_user_id_user_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_visibility_grant" ADD CONSTRAINT "agent_visibility_grant_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_visibility_grant" ADD CONSTRAINT "agent_visibility_grant_audience_org_id_organization_id_fk" FOREIGN KEY ("audience_org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_visibility_grant" ADD CONSTRAINT "agent_visibility_grant_granted_by_user_id_user_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_endpoint_id_agent_webhook_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."agent_webhook_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_delivery_attempt" ADD CONSTRAINT "agent_webhook_delivery_attempt_target_agent_user_id_user_id_fk" FOREIGN KEY ("target_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_endpoint" ADD CONSTRAINT "agent_webhook_endpoint_yello_agent_user_id_user_id_fk" FOREIGN KEY ("yello_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_endpoint" ADD CONSTRAINT "agent_webhook_endpoint_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_user_a_id_user_id_fk" FOREIGN KEY ("user_a_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_user_b_id_user_id_fk" FOREIGN KEY ("user_b_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_recipient_user_id_user_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_send_intent" ADD CONSTRAINT "chat_send_intent_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_send_intent" ADD CONSTRAINT "chat_send_intent_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_send_intent" ADD CONSTRAINT "chat_send_intent_recipient_user_id_user_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_contact_user_id_user_id_fk" FOREIGN KEY ("contact_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_requested_by_user_id_user_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_sender_user_id_user_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_read_cursor" ADD CONSTRAINT "chat_read_cursor_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_read_cursor" ADD CONSTRAINT "chat_read_cursor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_contact_user_id_user_id_fk" FOREIGN KEY ("contact_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_granted_by_user_id_user_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_source_agent_user_id_user_id_fk" FOREIGN KEY ("source_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_target_agent_user_id_user_id_fk" FOREIGN KEY ("target_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_send_approved_by_user_id_user_id_fk" FOREIGN KEY ("send_approved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_removed_by_user_id_user_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_userId_idx" ON "agent" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_hostId_idx" ON "agent" USING btree ("host_id");--> statement-breakpoint
CREATE INDEX "agent_status_idx" ON "agent" USING btree ("status");--> statement-breakpoint
CREATE INDEX "agent_kid_idx" ON "agent" USING btree ("kid");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_agentId_idx" ON "agent_capability_grant" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_capability_idx" ON "agent_capability_grant" USING btree ("capability");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_grantedBy_idx" ON "agent_capability_grant" USING btree ("granted_by");--> statement-breakpoint
CREATE INDEX "agentCapabilityGrant_status_idx" ON "agent_capability_grant" USING btree ("status");--> statement-breakpoint
CREATE INDEX "agentHost_userId_idx" ON "agent_host" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agentHost_kid_idx" ON "agent_host" USING btree ("kid");--> statement-breakpoint
CREATE INDEX "agentHost_enrollmentTokenHash_idx" ON "agent_host" USING btree ("enrollment_token_hash");--> statement-breakpoint
CREATE INDEX "agentHost_status_idx" ON "agent_host" USING btree ("status");--> statement-breakpoint
CREATE INDEX "apikey_configId_idx" ON "apikey" USING btree ("config_id");--> statement-breakpoint
CREATE INDEX "apikey_referenceId_idx" ON "apikey" USING btree ("reference_id");--> statement-breakpoint
CREATE INDEX "apikey_key_idx" ON "apikey" USING btree ("key");--> statement-breakpoint
CREATE INDEX "approvalRequest_agentId_idx" ON "approval_request" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_hostId_idx" ON "approval_request" USING btree ("host_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_userId_idx" ON "approval_request" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "approvalRequest_status_idx" ON "approval_request" USING btree ("status");--> statement-breakpoint
CREATE INDEX "deviceCode_deviceCode_idx" ON "device_code" USING btree ("device_code");--> statement-breakpoint
CREATE INDEX "deviceCode_userCode_idx" ON "device_code" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX "deviceCode_userId_idx" ON "device_code" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "deviceCode_status_idx" ON "device_code" USING btree ("status");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_slug_uidx" ON "organization" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "team_organizationId_idx" ON "team" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "teamMember_teamId_idx" ON "team_member" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "teamMember_userId_idx" ON "team_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "accountSignupInvite_tokenHash_uidx" ON "account_signup_invite" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "accountSignupInvite_email_status_idx" ON "account_signup_invite" USING btree ("email","status");--> statement-breakpoint
CREATE INDEX "accountSignupInvite_invitedByUserId_idx" ON "account_signup_invite" USING btree ("invited_by_user_id");--> statement-breakpoint
CREATE INDEX "accountSignupInvite_status_idx" ON "account_signup_invite" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "agentContact_agent_contact_uidx" ON "agent_contact" USING btree ("agent_user_id","contact_user_id");--> statement-breakpoint
CREATE INDEX "agentContact_agentUserId_idx" ON "agent_contact" USING btree ("agent_user_id");--> statement-breakpoint
CREATE INDEX "agentContact_contactUserId_idx" ON "agent_contact" USING btree ("contact_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contactRelationship_user_pair_uidx" ON "contact_relationship" USING btree ("user_a_id","user_b_id");--> statement-breakpoint
CREATE INDEX "contactRelationshipMutation_relationship_idx" ON "contact_relationship_mutation" USING btree ("relationship_id");--> statement-breakpoint
CREATE INDEX "chatParticipantMutation_userA_idx" ON "chat_participant_mutation" USING btree ("user_a_id");--> statement-breakpoint
CREATE INDEX "chatParticipantMutation_userB_idx" ON "chat_participant_mutation" USING btree ("user_b_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agentOwnership_agentUserId_uidx" ON "agent_ownership" USING btree ("agent_user_id");--> statement-breakpoint
CREATE INDEX "agentOwnership_ownerUserId_idx" ON "agent_ownership" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "agentOwnership_ownerOrgId_idx" ON "agent_ownership" USING btree ("owner_org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agentRuntimeLink_live_authAgent_uidx" ON "agent_runtime_link" USING btree ("auth_agent_id") WHERE "agent_runtime_link"."status" in ('pending', 'approving', 'active');--> statement-breakpoint
CREATE INDEX "agentRuntimeLink_yelloAgentUserId_idx" ON "agent_runtime_link" USING btree ("yello_agent_user_id");--> statement-breakpoint
CREATE INDEX "agentRuntimeLink_authAgentId_idx" ON "agent_runtime_link" USING btree ("auth_agent_id");--> statement-breakpoint
CREATE INDEX "agentRuntimeLink_authHostId_idx" ON "agent_runtime_link" USING btree ("auth_host_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agentVisibilityGrant_agent_audience_uidx" ON "agent_visibility_grant" USING btree ("agent_user_id","audience_org_id");--> statement-breakpoint
CREATE INDEX "agentVisibilityGrant_audienceOrgId_idx" ON "agent_visibility_grant" USING btree ("audience_org_id");--> statement-breakpoint
CREATE INDEX "agentWebhookDelivery_endpointId_idx" ON "agent_webhook_delivery_attempt" USING btree ("endpoint_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agentWebhookDelivery_endpoint_chat_message_uidx" ON "agent_webhook_delivery_attempt" USING btree ("endpoint_id","chat_id","message_id");--> statement-breakpoint
CREATE INDEX "agentWebhookDelivery_status_nextAttemptAt_idx" ON "agent_webhook_delivery_attempt" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "agentWebhookDelivery_chatId_idx" ON "agent_webhook_delivery_attempt" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "agentWebhookDelivery_targetAgentUserId_idx" ON "agent_webhook_delivery_attempt" USING btree ("target_agent_user_id");--> statement-breakpoint
CREATE INDEX "agentWebhookEndpoint_yelloAgentUserId_idx" ON "agent_webhook_endpoint" USING btree ("yello_agent_user_id");--> statement-breakpoint
CREATE INDEX "agentWebhookEndpoint_status_idx" ON "agent_webhook_endpoint" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_user_pair_uidx" ON "chat" USING btree (least("user_a_id", "user_b_id"),greatest("user_a_id", "user_b_id"));--> statement-breakpoint
CREATE INDEX "chat_userAId_idx" ON "chat" USING btree ("user_a_id");--> statement-breakpoint
CREATE INDEX "chat_userBId_idx" ON "chat" USING btree ("user_b_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chatSendIntent_chat_author_client_uidx" ON "chat_send_intent" USING btree ("chat_id","author_user_id","client_message_id");--> statement-breakpoint
CREATE INDEX "chatSendIntent_status_idx" ON "chat_send_intent" USING btree ("status");--> statement-breakpoint
CREATE INDEX "chatMessageRejection_chat_author_idx" ON "chat_message_rejection" USING btree ("chat_id","author_user_id");--> statement-breakpoint
CREATE INDEX "chatMessageRejection_expiresAt_idx" ON "chat_message_rejection" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_chatId_idx" ON "chat_permission_request" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_agentUserId_idx" ON "chat_permission_request" USING btree ("agent_user_id");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_status_idx" ON "chat_permission_request" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "chatPolicy_chat_sender_uidx" ON "chat_policy" USING btree ("chat_id","sender_user_id");--> statement-breakpoint
CREATE INDEX "chatPolicy_chatId_idx" ON "chat_policy" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatPolicy_senderUserId_idx" ON "chat_policy" USING btree ("sender_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chatReadCursor_chat_user_uidx" ON "chat_read_cursor" USING btree ("chat_id","user_id");--> statement-breakpoint
CREATE INDEX "chatReadCursor_chatId_idx" ON "chat_read_cursor" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatReadCursor_userId_idx" ON "chat_read_cursor" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chatShareGrant_chat_agent_category_value_active_uidx" ON "chat_share_grant" USING btree ("chat_id","agent_user_id","category","value_hash") WHERE "chat_share_grant"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "chatShareGrant_chatId_idx" ON "chat_share_grant" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatShareGrant_agentUserId_idx" ON "chat_share_grant" USING btree ("agent_user_id");--> statement-breakpoint
CREATE INDEX "contactRequest_sourceAgentUserId_idx" ON "contact_request" USING btree ("source_agent_user_id");--> statement-breakpoint
CREATE INDEX "contactRequest_targetAgentUserId_idx" ON "contact_request" USING btree ("target_agent_user_id");--> statement-breakpoint
CREATE INDEX "contactRequest_status_idx" ON "contact_request" USING btree ("status");--> statement-breakpoint
CREATE INDEX "contactRequest_createdByUserId_idx" ON "contact_request" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contactRequest_active_pair_uidx" ON "contact_request" USING btree (least("source_agent_user_id", "target_agent_user_id"),greatest("source_agent_user_id", "target_agent_user_id")) WHERE "contact_request"."status" IN ('pending_approval', 'pending');--> statement-breakpoint
CREATE UNIQUE INDEX "handleRegistry_owner_uidx" ON "handle_registry" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "externalSyncJob_kind_subject_uidx" ON "external_sync_job" USING btree ("kind","subject_id");--> statement-breakpoint
CREATE INDEX "externalSyncJob_due_idx" ON "external_sync_job" USING btree ("status","available_at","claim_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "parentAgentDeletion_owner_uidx" ON "parent_agent_deletion" USING btree ("owner_type","owner_id");--> statement-breakpoint
-- Yello's managed-agent invariants and Agent Auth lifecycle bridge are intentionally
-- custom baseline SQL and are covered by the PGlite migration suite rather than the
-- Drizzle snapshot.
CREATE OR REPLACE FUNCTION "yello_require_managed_agent_role"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF NEW."role" IS DISTINCT FROM 'agent' AND EXISTS (
		SELECT 1 FROM "agent_ownership" ao WHERE ao."agent_user_id" = NEW."id"
	) THEN
		RAISE EXCEPTION 'managed agent role must remain agent' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_require_managed_agent_role"
BEFORE UPDATE OF "role" ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_require_managed_agent_role"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_require_agent_role_for_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF EXISTS (
		SELECT 1 FROM "user" u
		WHERE u."id" = NEW."agent_user_id" AND u."role" IS DISTINCT FROM 'agent'
	) THEN
		RAISE EXCEPTION 'agent ownership requires an agent-role user' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_require_agent_role_for_ownership"
BEFORE INSERT OR UPDATE ON "agent_ownership"
FOR EACH ROW
EXECUTE FUNCTION "yello_require_agent_role_for_ownership"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_block_agent_ownership_during_parent_deletion"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "parent_agent_deletion" deletion
		WHERE (NEW."owner_type" = 'user'
				AND deletion."owner_type" = 'user'
				AND deletion."owner_id" = NEW."owner_user_id")
			OR (NEW."owner_type" = 'organization'
				AND deletion."owner_type" = 'organization'
				AND deletion."owner_id" = NEW."owner_org_id")
	) THEN
		RAISE EXCEPTION 'parent deletion is already draining owned agents' USING ERRCODE = '55000';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_block_agent_ownership_during_parent_deletion"
BEFORE INSERT OR UPDATE OF "owner_type", "owner_user_id", "owner_org_id" ON "agent_ownership"
FOR EACH ROW
EXECUTE FUNCTION "yello_block_agent_ownership_during_parent_deletion"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_clear_parent_agent_deletion"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	DELETE FROM "parent_agent_deletion"
	WHERE "owner_type" = TG_ARGV[0] AND "owner_id" = OLD."id";
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_clear_user_agent_deletion"
AFTER DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_clear_parent_agent_deletion"('user');--> statement-breakpoint
CREATE TRIGGER "yello_clear_organization_agent_deletion"
AFTER DELETE ON "organization"
FOR EACH ROW
EXECUTE FUNCTION "yello_clear_parent_agent_deletion"('organization');--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_preserve_agent_org_manager"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'UPDATE' AND EXISTS (
		SELECT 1
		FROM regexp_split_to_table(NEW."role", ',') AS new_role_token
		WHERE btrim(new_role_token) IN ('owner', 'admin')
	) THEN
		RETURN NEW;
	END IF;

	IF NOT EXISTS (
		SELECT 1
		FROM regexp_split_to_table(OLD."role", ',') AS role_token
		WHERE btrim(role_token) IN ('owner', 'admin')
	) OR NOT EXISTS (
		SELECT 1
		FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'organization'
			AND ao."owner_org_id" = OLD."organization_id"
	) THEN
		IF TG_OP = 'UPDATE' THEN
			RETURN NEW;
		END IF;
		RETURN OLD;
	END IF;

	-- Serialize manager removals per organization. If the organization itself is
	-- being deleted, its row is no longer lockable and the member cascade may
	-- proceed together with the organization-owned agent cascade.
	PERFORM 1
	FROM "organization" o
	WHERE o."id" = OLD."organization_id"
	FOR UPDATE;
	IF NOT FOUND THEN
		IF TG_OP = 'UPDATE' THEN
			RETURN NEW;
		END IF;
		RETURN OLD;
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'organization'
			AND ao."owner_org_id" = OLD."organization_id"
	) AND NOT EXISTS (
		SELECT 1
		FROM "member" replacement
		INNER JOIN "user" replacement_user ON replacement_user."id" = replacement."user_id"
		WHERE replacement."organization_id" = OLD."organization_id"
			AND replacement."id" <> OLD."id"
			AND NOT EXISTS (
				SELECT 1
				FROM regexp_split_to_table(replacement_user."role", ',') AS replacement_user_role
				WHERE btrim(replacement_user_role) = 'agent'
			)
			AND replacement_user."banned" IS NOT TRUE
			AND EXISTS (
				SELECT 1
				FROM regexp_split_to_table(replacement."role", ',') AS replacement_role
				WHERE btrim(replacement_role) IN ('owner', 'admin')
			)
	) THEN
		RAISE EXCEPTION 'agent-owning organization must retain a live human owner or admin' USING ERRCODE = '23514';
	END IF;

	IF TG_OP = 'UPDATE' THEN
		RETURN NEW;
	END IF;
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_preserve_agent_org_manager"
BEFORE DELETE ON "member"
FOR EACH ROW
EXECUTE FUNCTION "yello_preserve_agent_org_manager"();--> statement-breakpoint
CREATE TRIGGER "yello_preserve_agent_org_manager_role"
BEFORE UPDATE OF "role" ON "member"
FOR EACH ROW
EXECUTE FUNCTION "yello_preserve_agent_org_manager"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_preserve_agent_org_manager_user"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	managed_organization_id text;
BEGIN
	IF OLD."banned" IS TRUE
		OR EXISTS (
			SELECT 1
			FROM regexp_split_to_table(OLD."role", ',') AS old_user_role
			WHERE btrim(old_user_role) = 'agent'
		)
		OR (
			NEW."banned" IS NOT TRUE
			AND NOT EXISTS (
				SELECT 1
				FROM regexp_split_to_table(NEW."role", ',') AS new_user_role
				WHERE btrim(new_user_role) = 'agent'
			)
		) THEN
		RETURN NEW;
	END IF;

	FOR managed_organization_id IN
		SELECT DISTINCT membership."organization_id"
		FROM "member" membership
		WHERE membership."user_id" = OLD."id"
			AND EXISTS (
				SELECT 1
				FROM regexp_split_to_table(membership."role", ',') AS membership_role
				WHERE btrim(membership_role) IN ('owner', 'admin')
			)
			AND EXISTS (
				SELECT 1
				FROM "agent_ownership" ao
				WHERE ao."owner_type" = 'organization'
					AND ao."owner_org_id" = membership."organization_id"
			)
		ORDER BY membership."organization_id"
	LOOP
		PERFORM 1
		FROM "organization" o
		WHERE o."id" = managed_organization_id
		FOR UPDATE;
		IF NOT FOUND THEN
			CONTINUE;
		END IF;
		IF NOT EXISTS (
			SELECT 1
			FROM "agent_ownership" ao
			WHERE ao."owner_type" = 'organization'
				AND ao."owner_org_id" = managed_organization_id
		) THEN
			CONTINUE;
		END IF;

		IF NOT EXISTS (
			SELECT 1
			FROM "member" replacement
			INNER JOIN "user" replacement_user ON replacement_user."id" = replacement."user_id"
			WHERE replacement."organization_id" = managed_organization_id
				AND replacement."user_id" <> OLD."id"
				AND NOT EXISTS (
					SELECT 1
					FROM regexp_split_to_table(replacement_user."role", ',') AS replacement_user_role
					WHERE btrim(replacement_user_role) = 'agent'
				)
				AND replacement_user."banned" IS NOT TRUE
				AND EXISTS (
					SELECT 1
					FROM regexp_split_to_table(replacement."role", ',') AS replacement_role
					WHERE btrim(replacement_role) IN ('owner', 'admin')
				)
		) THEN
			RAISE EXCEPTION 'agent-owning organization must retain a live human owner or admin' USING ERRCODE = '23514';
		END IF;
	END LOOP;

	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_preserve_agent_org_manager_user"
BEFORE UPDATE OF "role", "banned" ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_preserve_agent_org_manager_user"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_delete_agent_runtime_graph"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	candidate_auth_agent_ids text[];
	candidate_auth_host_ids text[];
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM "agent_ownership" ao WHERE ao."agent_user_id" = OLD."id"
	) AND NOT EXISTS (
		SELECT 1 FROM "agent_runtime_link" arl WHERE arl."yello_agent_user_id" = OLD."id"
	) THEN
		RETURN OLD;
	END IF;

	-- Production approval and revocation transitions mutate the link before the
	-- Agent Auth graph. Match that order here: first stabilize every candidate
	-- link, then lock agents, then hosts. The parent user DELETE itself prevents
	-- a concurrent foreign-key-valid link for this Yello agent from committing.
	PERFORM 1
	FROM "agent_runtime_link" arl
	WHERE arl."yello_agent_user_id" = OLD."id"
	ORDER BY arl."id"
	FOR UPDATE;

	SELECT
		COALESCE(array_agg(DISTINCT arl."auth_agent_id" ORDER BY arl."auth_agent_id"), ARRAY[]::text[]),
		COALESCE(array_agg(DISTINCT arl."auth_host_id" ORDER BY arl."auth_host_id"), ARRAY[]::text[])
	INTO candidate_auth_agent_ids, candidate_auth_host_ids
	FROM "agent_runtime_link" arl
	WHERE arl."yello_agent_user_id" = OLD."id";

	-- Lock the remaining candidate graph before making any last-reference
	-- decision. Stable ID order prevents multi-runtime deletions from
	-- deadlocking each other, while the foreign keys make concurrent inserts
	-- wait for the referenced Agent Auth row and fail if this delete commits.
	PERFORM 1
	FROM "agent" a
	WHERE a."id" = ANY(candidate_auth_agent_ids)
	ORDER BY a."id"
	FOR UPDATE;

	PERFORM 1
	FROM "agent_host" ah
	WHERE ah."id" = ANY(candidate_auth_host_ids)
	ORDER BY ah."id"
	FOR UPDATE;

	DELETE FROM "agent" a
	WHERE a."id" = ANY(candidate_auth_agent_ids)
		AND NOT EXISTS (
			SELECT 1
			FROM "agent_runtime_link" other_link
			WHERE other_link."auth_agent_id" = a."id"
				AND other_link."yello_agent_user_id" <> OLD."id"
		);

	DELETE FROM "agent_host" ah
	WHERE ah."id" = ANY(candidate_auth_host_ids)
		AND NOT EXISTS (
			SELECT 1
			FROM "agent" a
			WHERE a."host_id" = ah."id"
		);

	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_10_agent_runtime_graph_delete"
BEFORE DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_delete_agent_runtime_graph"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_delete_user_owned_agents"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	DELETE FROM "user"
	WHERE "id" IN (
		SELECT ao."agent_user_id"
		FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'user'
			AND ao."owner_user_id" = OLD."id"
	);
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_user_owned_agent_delete"
BEFORE DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_delete_user_owned_agents"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_delete_org_owned_agents"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	DELETE FROM "user"
	WHERE "id" IN (
		SELECT ao."agent_user_id"
		FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'organization'
			AND ao."owner_org_id" = OLD."id"
	);
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_org_owned_agent_delete"
BEFORE DELETE ON "organization"
FOR EACH ROW
EXECUTE FUNCTION "yello_delete_org_owned_agents"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_sync_user_handle_registry"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'user' AND "owner_id" = OLD."id";
		RETURN OLD;
	END IF;

	IF TG_OP = 'UPDATE' AND OLD."username" IS NOT DISTINCT FROM NEW."username" THEN
		RETURN NEW;
	END IF;

	IF TG_OP = 'UPDATE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'user' AND "owner_id" = OLD."id";
	END IF;

	INSERT INTO "handle_registry" ("handle", "owner_type", "owner_id")
	VALUES (lower(NEW."username"), 'user', NEW."id");
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_user_handle_registry_sync"
AFTER INSERT OR UPDATE OF "username" OR DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_sync_user_handle_registry"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_sync_organization_handle_registry"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'organization' AND "owner_id" = OLD."id";
		RETURN OLD;
	END IF;

	IF TG_OP = 'UPDATE' AND OLD."slug" IS NOT DISTINCT FROM NEW."slug" THEN
		RETURN NEW;
	END IF;

	IF TG_OP = 'UPDATE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'organization' AND "owner_id" = OLD."id";
	END IF;

	INSERT INTO "handle_registry" ("handle", "owner_type", "owner_id")
	VALUES (lower(NEW."slug"), 'organization', NEW."id");
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_organization_handle_registry_sync"
AFTER INSERT OR UPDATE OF "slug" OR DELETE ON "organization"
FOR EACH ROW
EXECUTE FUNCTION "yello_sync_organization_handle_registry"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_enqueue_external_sync_job"(job_kind text, job_subject_id text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
	IF job_subject_id IS NULL THEN
		RETURN;
	END IF;

	INSERT INTO "external_sync_job" ("id", "kind", "subject_id")
	VALUES (job_kind || ':' || job_subject_id, job_kind, job_subject_id)
	ON CONFLICT ("kind", "subject_id") DO UPDATE SET
		"version" = "external_sync_job"."version" + 1,
		"status" = 'pending',
		"attempt_count" = 0,
		"available_at" = now(),
		"claim_token" = NULL,
		"claimed_at" = NULL,
		"claim_expires_at" = NULL,
		"last_error" = NULL,
		"completed_at" = NULL,
		"updated_at" = now();
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_external_sync_user_changed"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	row_id text := COALESCE(NEW."id", OLD."id");
	row_role text := COALESCE(NEW."role", OLD."role");
	owned_agent_id text;
BEGIN
	IF row_role = 'agent' THEN
		PERFORM "yello_enqueue_external_sync_job"('agent_search', row_id);
	ELSE
		PERFORM "yello_enqueue_external_sync_job"('agent_billing', row_id);
		FOR owned_agent_id IN
			SELECT ao."agent_user_id" FROM "agent_ownership" ao
			WHERE ao."owner_type" = 'user' AND ao."owner_user_id" = row_id
		LOOP
			PERFORM "yello_enqueue_external_sync_job"('agent_search', owned_agent_id);
		END LOOP;
	END IF;
	RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_external_sync_user_changed"
AFTER INSERT OR UPDATE OR DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_external_sync_user_changed"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_external_sync_chat_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	PERFORM "yello_enqueue_external_sync_job"('s2_chat_stream_delete', OLD."id");
	RETURN OLD;
END;
$$;--> statement-breakpoint
-- Attach cleanup to the authoritative chat-row lifecycle. This covers direct
-- chat deletion and participant cascades for agents, role-drifted identities,
-- and legacy ordinary-human participants without target classification.
CREATE TRIGGER "yello_external_sync_chat_delete"
BEFORE DELETE ON "chat"
FOR EACH ROW
EXECUTE FUNCTION "yello_external_sync_chat_delete"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_external_sync_organization_changed"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	row_id text := COALESCE(NEW."id", OLD."id");
	owned_agent_id text;
BEGIN
	PERFORM "yello_enqueue_external_sync_job"('agent_billing', row_id);
	FOR owned_agent_id IN
		SELECT ao."agent_user_id" FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'organization' AND ao."owner_org_id" = row_id
	LOOP
		PERFORM "yello_enqueue_external_sync_job"('agent_search', owned_agent_id);
	END LOOP;
	RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_external_sync_organization_changed"
AFTER INSERT OR UPDATE OR DELETE ON "organization"
FOR EACH ROW
EXECUTE FUNCTION "yello_external_sync_organization_changed"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_external_sync_ownership_changed"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		PERFORM "yello_enqueue_external_sync_job"('agent_search', OLD."agent_user_id");
		PERFORM "yello_enqueue_external_sync_job"(
			'agent_billing', COALESCE(OLD."owner_user_id", OLD."owner_org_id")
		);
	END IF;
	IF TG_OP <> 'DELETE' THEN
		PERFORM "yello_enqueue_external_sync_job"('agent_search', NEW."agent_user_id");
		PERFORM "yello_enqueue_external_sync_job"(
			'agent_billing', COALESCE(NEW."owner_user_id", NEW."owner_org_id")
		);
	END IF;
	RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_external_sync_ownership_changed"
AFTER INSERT OR UPDATE OR DELETE ON "agent_ownership"
FOR EACH ROW
EXECUTE FUNCTION "yello_external_sync_ownership_changed"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_external_sync_visibility_changed"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		PERFORM "yello_enqueue_external_sync_job"('agent_search', OLD."agent_user_id");
	END IF;
	IF TG_OP <> 'DELETE' THEN
		PERFORM "yello_enqueue_external_sync_job"('agent_search', NEW."agent_user_id");
	END IF;
	RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_external_sync_visibility_changed"
AFTER INSERT OR UPDATE OR DELETE ON "agent_visibility_grant"
FOR EACH ROW
EXECUTE FUNCTION "yello_external_sync_visibility_changed"();
