-- Better Auth invokes its before-delete hooks separately from the owner delete.
-- Keep destructive cleanup in PostgreSQL so deleting an owner and its agents is
-- one atomic statement: if the parent delete fails, trigger-side agent deletes
-- roll back with it.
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
EXECUTE FUNCTION "yello_delete_org_owned_agents"();
