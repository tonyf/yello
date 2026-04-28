ALTER TABLE "agent_contact" ADD COLUMN "policy" text;--> statement-breakpoint
ALTER TABLE "friend_request" ADD COLUMN "created_by_user_id" text;--> statement-breakpoint
ALTER TABLE "friend_request" ADD COLUMN "send_approved_by_user_id" text;--> statement-breakpoint
ALTER TABLE "friend_request" ADD COLUMN "send_approved_at" timestamp;--> statement-breakpoint
ALTER TABLE "friend_request" ADD COLUMN "denied_at" timestamp;--> statement-breakpoint
ALTER TABLE "friend_request" ADD CONSTRAINT "friend_request_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friend_request" ADD CONSTRAINT "friend_request_send_approved_by_user_id_user_id_fk" FOREIGN KEY ("send_approved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "friendRequest_status_idx" ON "friend_request" USING btree ("status");--> statement-breakpoint
CREATE INDEX "friendRequest_createdByUserId_idx" ON "friend_request" USING btree ("created_by_user_id");