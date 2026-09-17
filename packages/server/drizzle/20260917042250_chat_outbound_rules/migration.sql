CREATE TABLE "chat_outbound_evaluation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ruleSetId" uuid NOT NULL,
	"policyRevision" integer NOT NULL,
	"operationId" uuid NOT NULL,
	"contentDigest" text NOT NULL,
	"outcome" text NOT NULL,
	"results" jsonb NOT NULL,
	"requestedModel" text NOT NULL,
	"returnedModel" text,
	"decisionVersion" text NOT NULL,
	"latencyMs" integer NOT NULL,
	"inputTokens" integer,
	"outputTokens" integer,
	"createdAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_outbound_rule_revision" (
	"ruleSetId" uuid,
	"revision" integer,
	"rules" jsonb NOT NULL,
	"updatedByUserId" uuid,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chat_outbound_rule_revision_pkey" PRIMARY KEY("ruleSetId","revision")
);
--> statement-breakpoint
CREATE TABLE "chat_outbound_rule_set" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"chatId" uuid NOT NULL,
	"senderAgentId" uuid NOT NULL,
	"revision" integer NOT NULL,
	"rules" jsonb NOT NULL,
	"updatedByUserId" uuid,
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_outbound_evaluation_history_idx" ON "chat_outbound_evaluation" ("ruleSetId","createdAt","id");--> statement-breakpoint
CREATE INDEX "chat_outbound_evaluation_retention_idx" ON "chat_outbound_evaluation" ("createdAt");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_outbound_rule_set_direction_uidx" ON "chat_outbound_rule_set" ("chatId","senderAgentId");--> statement-breakpoint
ALTER TABLE "chat_outbound_evaluation" ADD CONSTRAINT "chat_outbound_evaluation_6lmnpdLPSByf_fkey" FOREIGN KEY ("ruleSetId","policyRevision") REFERENCES "chat_outbound_rule_revision"("ruleSetId","revision") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_revision" ADD CONSTRAINT "chat_outbound_rule_revision_5aeP6idWSIAG_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "chat_outbound_rule_set"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_revision" ADD CONSTRAINT "chat_outbound_rule_revision_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_set" ADD CONSTRAINT "chat_outbound_rule_set_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_set" ADD CONSTRAINT "chat_outbound_rule_set_senderAgentId_agent_profile_id_fkey" FOREIGN KEY ("senderAgentId") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_outbound_rule_set" ADD CONSTRAINT "chat_outbound_rule_set_updatedByUserId_user_id_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "user"("id") ON DELETE SET NULL;