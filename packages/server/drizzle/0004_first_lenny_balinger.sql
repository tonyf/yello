CREATE TABLE IF NOT EXISTS "parent_agent_deletion" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "parentAgentDeletion_owner_uidx" ON "parent_agent_deletion" USING btree ("owner_type","owner_id");--> statement-breakpoint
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
DROP TRIGGER IF EXISTS "yello_block_agent_ownership_during_parent_deletion" ON "agent_ownership";--> statement-breakpoint
CREATE TRIGGER "yello_block_agent_ownership_during_parent_deletion"
BEFORE INSERT OR UPDATE OF "owner_type", "owner_user_id", "owner_org_id" ON "agent_ownership"
FOR EACH ROW
EXECUTE FUNCTION "yello_block_agent_ownership_during_parent_deletion"();
--> statement-breakpoint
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
DROP TRIGGER IF EXISTS "yello_clear_user_agent_deletion" ON "user";--> statement-breakpoint
CREATE TRIGGER "yello_clear_user_agent_deletion"
AFTER DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_clear_parent_agent_deletion"('user');--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_clear_organization_agent_deletion" ON "organization";--> statement-breakpoint
CREATE TRIGGER "yello_clear_organization_agent_deletion"
AFTER DELETE ON "organization"
FOR EACH ROW
EXECUTE FUNCTION "yello_clear_parent_agent_deletion"('organization');
