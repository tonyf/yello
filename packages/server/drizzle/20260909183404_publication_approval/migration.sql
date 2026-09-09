CREATE TABLE "agent_publication_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"profile_id" uuid NOT NULL,
	"runtime_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"profile_version" timestamp NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_publication_request_profile_idx" ON "agent_publication_request" ("profile_id");--> statement-breakpoint
ALTER TABLE "agent_publication_request" ADD CONSTRAINT "agent_publication_request_profile_id_agent_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "agent_profile"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_publication_request" ADD CONSTRAINT "agent_publication_request_runtime_id_agent_auth_id_fkey" FOREIGN KEY ("runtime_id") REFERENCES "agent_auth"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_publication_request" ADD CONSTRAINT "agent_publication_request_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;