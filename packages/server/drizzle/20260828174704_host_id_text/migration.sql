ALTER TABLE "agent_auth" DROP CONSTRAINT "agent_auth_host_id_agent_host_id_fkey";--> statement-breakpoint
ALTER TABLE "approval_request" DROP CONSTRAINT "approval_request_host_id_agent_host_id_fkey";--> statement-breakpoint
ALTER TABLE "agent_host" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agent_auth" ALTER COLUMN "host_id" SET DATA TYPE text USING "host_id"::text;--> statement-breakpoint
ALTER TABLE "agent_host" ALTER COLUMN "id" SET DATA TYPE text USING "id"::text;--> statement-breakpoint
ALTER TABLE "approval_request" ALTER COLUMN "host_id" SET DATA TYPE text USING "host_id"::text;--> statement-breakpoint
ALTER TABLE "agent_host" ALTER COLUMN "id" SET DEFAULT pg_catalog.gen_random_uuid()::text;--> statement-breakpoint
ALTER TABLE "agent_auth" ADD CONSTRAINT "agent_auth_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_host_id_agent_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "agent_host"("id") ON DELETE CASCADE ON UPDATE CASCADE;
