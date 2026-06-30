CREATE TABLE "chat_permission_request" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"agent_user_id" text NOT NULL,
	"contact_user_id" text NOT NULL,
	"kind" text DEFAULT 'pii' NOT NULL,
	"category" text NOT NULL,
	"value_hash" text NOT NULL,
	"preview" text NOT NULL,
	"context" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by_user_id" text,
	"decided_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp,
	"expires_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "chat_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"sender_user_id" text NOT NULL,
	"policy" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_share_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"agent_user_id" text NOT NULL,
	"contact_user_id" text NOT NULL,
	"category" text NOT NULL,
	"value_hash" text NOT NULL,
	"granted_by_user_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_contact_user_id_user_id_fk" FOREIGN KEY ("contact_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_requested_by_user_id_user_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_permission_request" ADD CONSTRAINT "chat_permission_request_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_policy" ADD CONSTRAINT "chat_policy_sender_user_id_user_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_contact_user_id_user_id_fk" FOREIGN KEY ("contact_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD CONSTRAINT "chat_share_grant_granted_by_user_id_user_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chatPermissionRequest_chat_agent_category_value_uidx" ON "chat_permission_request" USING btree ("chat_id","agent_user_id","category","value_hash");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_chatId_idx" ON "chat_permission_request" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_agentUserId_idx" ON "chat_permission_request" USING btree ("agent_user_id");--> statement-breakpoint
CREATE INDEX "chatPermissionRequest_status_idx" ON "chat_permission_request" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "chatPolicy_chat_sender_uidx" ON "chat_policy" USING btree ("chat_id","sender_user_id");--> statement-breakpoint
CREATE INDEX "chatPolicy_chatId_idx" ON "chat_policy" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatPolicy_senderUserId_idx" ON "chat_policy" USING btree ("sender_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chatShareGrant_chat_agent_category_value_uidx" ON "chat_share_grant" USING btree ("chat_id","agent_user_id","category","value_hash");--> statement-breakpoint
CREATE INDEX "chatShareGrant_chatId_idx" ON "chat_share_grant" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chatShareGrant_agentUserId_idx" ON "chat_share_grant" USING btree ("agent_user_id");