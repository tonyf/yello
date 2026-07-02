DROP INDEX "chatShareGrant_chat_agent_category_value_uidx";--> statement-breakpoint
ALTER TABLE "chat_share_grant" ADD COLUMN "encrypted_value" text;--> statement-breakpoint
-- Keep the earliest active grant per chat/category/value before enforcing active-only uniqueness.
DELETE FROM "chat_share_grant" a
USING "chat_share_grant" b
WHERE a.revoked_at IS NULL AND b.revoked_at IS NULL
  AND a.chat_id = b.chat_id AND a.category = b.category AND a.value_hash = b.value_hash
  AND (b.created_at < a.created_at OR (b.created_at = a.created_at AND b.id < a.id));--> statement-breakpoint
CREATE UNIQUE INDEX "chatShareGrant_chat_category_value_uidx" ON "chat_share_grant" USING btree ("chat_id","category","value_hash") WHERE "chat_share_grant"."revoked_at" IS NULL;
