ALTER TABLE "mcp_agent_grant" ADD COLUMN "authorization_key" text;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_authorization_key_key" UNIQUE("authorization_key");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mcp_agent_grant_guard_authority()
RETURNS trigger AS $$
BEGIN
	IF ROW(NEW."id", NEW."authorization_key", NEW."user_id", NEW."client_id", NEW."session_id", NEW."resource",
		NEW."profile_id", NEW."runtime_id", NEW."approved_scopes", NEW."created_at", NEW."expires_at")
		IS DISTINCT FROM
		ROW(OLD."id", OLD."authorization_key", OLD."user_id", OLD."client_id", OLD."session_id", OLD."resource",
		OLD."profile_id", OLD."runtime_id", OLD."approved_scopes", OLD."created_at", OLD."expires_at") THEN
		RAISE EXCEPTION 'mcp_agent_grant_binding_immutable';
	END IF;
	IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
		RAISE EXCEPTION 'mcp_agent_grant_revocation_irreversible';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
