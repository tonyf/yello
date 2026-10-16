CREATE TABLE "mcp_chat_binding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connectionId" uuid NOT NULL,
	"conversationKey" text NOT NULL,
	"profileId" uuid CONSTRAINT "mcp_chat_binding_profile" UNIQUE,
	"runtimeId" uuid,
	"consentGrantId" uuid NOT NULL,
	"capabilityCeiling" text[] NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"lastActiveAt" timestamp with time zone DEFAULT now() NOT NULL,
	"deletedAt" timestamp with time zone,
	"foregroundActionId" uuid,
	"monitorHeadId" uuid,
	"journalPosition" integer DEFAULT 0 NOT NULL,
	"discoveryCursor" text,
	"lastScanAt" timestamp with time zone DEFAULT 'epoch' NOT NULL,
	CONSTRAINT "mcp_chat_binding_conversation" UNIQUE("connectionId","conversationKey")
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_action" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"bindingId" uuid NOT NULL,
	"profileId" uuid NOT NULL,
	"runtimeId" uuid NOT NULL,
	"unitId" uuid,
	"slotId" uuid,
	"chatId" uuid,
	"peerId" uuid,
	"contentDigest" text NOT NULL,
	"requestId" uuid DEFAULT gen_random_uuid() NOT NULL UNIQUE,
	"revision" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'prepared' NOT NULL,
	"attemptId" uuid,
	"admissionFence" integer,
	"appendStartedAt" timestamp with time zone,
	"appendSource" jsonb,
	"outcome" jsonb,
	"preparatoryEffects" jsonb DEFAULT '[]' NOT NULL,
	"reconciledAt" timestamp with time zone,
	"predecessorId" uuid UNIQUE,
	"transitionId" uuid,
	"successorId" uuid,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_cloud_action_kind" CHECK (("unitId" is null and "slotId" is null) or ("unitId" is not null and "slotId" is not null))
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_checkpoint" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"bindingId" uuid NOT NULL,
	"chatId" uuid NOT NULL,
	"streamId" text NOT NULL,
	"generation" text NOT NULL,
	"position" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_cloud_checkpoint_source" UNIQUE("bindingId","chatId","streamId","generation")
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_claim_renewal" (
	"id" uuid PRIMARY KEY,
	"unitId" uuid NOT NULL,
	"claimId" uuid NOT NULL,
	"fence" integer NOT NULL,
	"leaseExpiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"userId" uuid NOT NULL,
	"clientId" text NOT NULL,
	"resource" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"revokedAt" timestamp with time zone,
	CONSTRAINT "mcp_cloud_connection_namespace" UNIQUE("userId","clientId","resource")
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"bindingId" uuid NOT NULL,
	"chatId" uuid NOT NULL,
	"sourceIdentity" text NOT NULL,
	"streamKey" text NOT NULL,
	"streamId" text NOT NULL,
	"generation" text NOT NULL,
	"position" text NOT NULL,
	"journalPosition" integer NOT NULL,
	"automated" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_cloud_message_source" UNIQUE("bindingId","sourceIdentity"),
	CONSTRAINT "mcp_cloud_message_order" UNIQUE("bindingId","journalPosition")
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_monitor" (
	"logicalId" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"bindingId" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"intentDigest" text NOT NULL,
	"policyId" uuid NOT NULL,
	"predecessorId" uuid UNIQUE,
	"transitionId" uuid,
	"successorId" uuid,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_policy" (
	"id" uuid PRIMARY KEY,
	"monitorId" uuid NOT NULL,
	"logicalSubscriptionId" uuid NOT NULL,
	"bindingId" uuid NOT NULL,
	"eventName" text NOT NULL,
	"instruction" text NOT NULL,
	"chatId" uuid,
	"startPositions" jsonb NOT NULL,
	"endPositions" jsonb,
	"slots" jsonb NOT NULL,
	"activationPosition" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"revokedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mcp_cloud_processing" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"bindingId" uuid NOT NULL,
	"policyId" uuid NOT NULL,
	"messageId" uuid,
	"sourceIdentity" text NOT NULL,
	"claimId" uuid,
	"claimAttemptId" uuid,
	"fence" integer DEFAULT 0 NOT NULL,
	"leaseExpiresAt" timestamp with time zone,
	"state" text DEFAULT 'pending' NOT NULL,
	"outcome" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_cloud_processing_unit" UNIQUE("bindingId","policyId","sourceIdentity")
);
--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD COLUMN "connectionId" uuid;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD COLUMN "provisionChatAgents" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD COLUMN "unitId" uuid;--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD COLUMN "journalPosition" integer;--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ADD COLUMN "policyId" uuid;--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ADD COLUMN "pausedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ALTER COLUMN "profile_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ALTER COLUMN "runtime_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ALTER COLUMN "deliveryId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ALTER COLUMN "ruleId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD CONSTRAINT "mcp_event_delivery_message_unit" UNIQUE("subscriptionId","unitId");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_cloud_action_slot" ON "mcp_cloud_action" ("unitId","slotId") WHERE "unitId" is not null;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_connectionId_mcp_cloud_connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "mcp_cloud_connection"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_chat_binding" ADD CONSTRAINT "mcp_chat_binding_connectionId_mcp_cloud_connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "mcp_cloud_connection"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_chat_binding" ADD CONSTRAINT "mcp_chat_binding_profileId_agent_profile_id_fkey" FOREIGN KEY ("profileId") REFERENCES "agent_profile"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "mcp_chat_binding" ADD CONSTRAINT "mcp_chat_binding_runtimeId_agent_auth_id_fkey" FOREIGN KEY ("runtimeId") REFERENCES "agent_auth"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "mcp_cloud_action" ADD CONSTRAINT "mcp_cloud_action_bindingId_mcp_chat_binding_id_fkey" FOREIGN KEY ("bindingId") REFERENCES "mcp_chat_binding"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_action" ADD CONSTRAINT "mcp_cloud_action_unitId_mcp_cloud_processing_id_fkey" FOREIGN KEY ("unitId") REFERENCES "mcp_cloud_processing"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_checkpoint" ADD CONSTRAINT "mcp_cloud_checkpoint_bindingId_mcp_chat_binding_id_fkey" FOREIGN KEY ("bindingId") REFERENCES "mcp_chat_binding"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_claim_renewal" ADD CONSTRAINT "mcp_cloud_claim_renewal_unitId_mcp_cloud_processing_id_fkey" FOREIGN KEY ("unitId") REFERENCES "mcp_cloud_processing"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_connection" ADD CONSTRAINT "mcp_cloud_connection_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_connection" ADD CONSTRAINT "mcp_cloud_connection_clientId_oauth_client_client_id_fkey" FOREIGN KEY ("clientId") REFERENCES "oauth_client"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_message" ADD CONSTRAINT "mcp_cloud_message_bindingId_mcp_chat_binding_id_fkey" FOREIGN KEY ("bindingId") REFERENCES "mcp_chat_binding"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_monitor" ADD CONSTRAINT "mcp_cloud_monitor_bindingId_mcp_chat_binding_id_fkey" FOREIGN KEY ("bindingId") REFERENCES "mcp_chat_binding"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_policy" ADD CONSTRAINT "mcp_cloud_policy_monitorId_mcp_cloud_monitor_id_fkey" FOREIGN KEY ("monitorId") REFERENCES "mcp_cloud_monitor"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_policy" ADD CONSTRAINT "mcp_cloud_policy_bindingId_mcp_chat_binding_id_fkey" FOREIGN KEY ("bindingId") REFERENCES "mcp_chat_binding"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_processing" ADD CONSTRAINT "mcp_cloud_processing_bindingId_mcp_chat_binding_id_fkey" FOREIGN KEY ("bindingId") REFERENCES "mcp_chat_binding"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_processing" ADD CONSTRAINT "mcp_cloud_processing_policyId_mcp_cloud_policy_id_fkey" FOREIGN KEY ("policyId") REFERENCES "mcp_cloud_policy"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_cloud_processing" ADD CONSTRAINT "mcp_cloud_processing_messageId_mcp_cloud_message_id_fkey" FOREIGN KEY ("messageId") REFERENCES "mcp_cloud_message"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD CONSTRAINT "mcp_event_delivery_unitId_mcp_cloud_processing_id_fkey" FOREIGN KEY ("unitId") REFERENCES "mcp_cloud_processing"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ADD CONSTRAINT "mcp_event_subscription_policyId_mcp_cloud_policy_id_fkey" FOREIGN KEY ("policyId") REFERENCES "mcp_cloud_policy"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_mode" CHECK (("connectionId" is null and "profile_id" is not null and "runtime_id" is not null and not "provisionChatAgents") or ("connectionId" is not null and "profile_id" is null and "runtime_id" is null and "provisionChatAgents"));--> statement-breakpoint
ALTER TABLE "mcp_event_delivery" ADD CONSTRAINT "mcp_event_delivery_source" CHECK (("deliveryId" is not null and "unitId" is null) or ("deliveryId" is null and "unitId" is not null));--> statement-breakpoint
ALTER TABLE "mcp_event_subscription" ADD CONSTRAINT "mcp_event_subscription_source" CHECK (("ruleId" is not null and "policyId" is null) or ("ruleId" is null and "policyId" is not null));