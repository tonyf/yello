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