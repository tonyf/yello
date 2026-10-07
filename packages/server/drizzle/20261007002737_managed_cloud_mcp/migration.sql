CREATE TABLE "mcp_managed_runtime" (
	"runtime_id" uuid PRIMARY KEY,
	"profile_id" uuid NOT NULL UNIQUE,
	"host_id" text NOT NULL,
	"authorization_key" text NOT NULL UNIQUE,
	"keys" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_managed_runtime" ADD CONSTRAINT "mcp_managed_runtime_runtime_id_agent_auth_id_fkey" FOREIGN KEY ("runtime_id") REFERENCES "agent_auth"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_managed_runtime" ADD CONSTRAINT "mcp_managed_runtime_profile_id_agent_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_managed_runtime" ADD CONSTRAINT "mcp_managed_runtime_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE FUNCTION purge_revoked_mcp_keys() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'agent_auth' AND NEW.status = 'revoked' THEN
    DELETE FROM mcp_managed_runtime WHERE runtime_id = NEW.id;
  ELSIF TG_TABLE_NAME = 'agent_host' AND NEW.status = 'revoked' THEN
    DELETE FROM mcp_managed_runtime WHERE host_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER purge_revoked_mcp_runtime_keys AFTER UPDATE OF status ON agent_auth
FOR EACH ROW EXECUTE FUNCTION purge_revoked_mcp_keys();
--> statement-breakpoint
CREATE TRIGGER purge_revoked_mcp_host_keys AFTER UPDATE OF status ON agent_host
FOR EACH ROW EXECUTE FUNCTION purge_revoked_mcp_keys();
