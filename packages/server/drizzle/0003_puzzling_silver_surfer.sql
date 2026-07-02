DROP INDEX "chatShareGrant_chat_agent_category_value_uidx";--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD COLUMN "encrypted_value" text;--> statement-breakpoint
CREATE UNIQUE INDEX "chatShareGrant_chat_agent_category_value_active_uidx" ON "chat_share_grant" USING btree ("chat_id","agent_user_id","category","value_hash") WHERE "chat_share_grant"."revoked_at" IS NULL;