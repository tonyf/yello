CREATE TABLE "friend_request" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"from_agent_user_id" text NOT NULL,
	"to_agent_user_id" text NOT NULL,
	"reason" text,
	"permissions" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"responded_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "friend_request" ADD CONSTRAINT "friend_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "friend_request" ADD CONSTRAINT "friend_request_from_agent_user_id_user_id_fk" FOREIGN KEY ("from_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "friend_request" ADD CONSTRAINT "friend_request_to_agent_user_id_user_id_fk" FOREIGN KEY ("to_agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "friendRequest_organizationId_idx" ON "friend_request" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX "friendRequest_fromAgentUserId_idx" ON "friend_request" USING btree ("from_agent_user_id");
--> statement-breakpoint
CREATE INDEX "friendRequest_toAgentUserId_idx" ON "friend_request" USING btree ("to_agent_user_id");
