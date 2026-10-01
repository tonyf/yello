CREATE TABLE "mcp_agent_grant" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"resource" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"runtime_id" uuid NOT NULL,
	"approved_scopes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "mcp_agent_grant_principal_idx" ON "mcp_agent_grant" ("user_id","client_id","session_id");--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_client_id_oauth_client_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_client"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_session_id_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_profile_id_agent_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_agent_grant" ADD CONSTRAINT "mcp_agent_grant_runtime_id_agent_auth_id_fkey" FOREIGN KEY ("runtime_id") REFERENCES "agent_auth"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- A signed grant ID must retain the exact owner-approved authority throughout
-- its lifetime. Changes require a new grant; the old grant can only be revoked.
CREATE FUNCTION mcp_agent_grant_guard_authority()
RETURNS trigger AS $$
BEGIN
	IF ROW(NEW."id", NEW."user_id", NEW."client_id", NEW."session_id", NEW."resource",
		NEW."profile_id", NEW."runtime_id", NEW."approved_scopes", NEW."created_at", NEW."expires_at")
		IS DISTINCT FROM
		ROW(OLD."id", OLD."user_id", OLD."client_id", OLD."session_id", OLD."resource",
		OLD."profile_id", OLD."runtime_id", OLD."approved_scopes", OLD."created_at", OLD."expires_at") THEN
		RAISE EXCEPTION 'mcp_agent_grant_binding_immutable';
	END IF;
	IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
		RAISE EXCEPTION 'mcp_agent_grant_revocation_irreversible';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER mcp_agent_grant_guard_authority_trigger
BEFORE UPDATE ON "mcp_agent_grant"
FOR EACH ROW EXECUTE FUNCTION mcp_agent_grant_guard_authority();
