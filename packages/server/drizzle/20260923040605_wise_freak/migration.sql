ALTER TABLE "agent_host" ADD COLUMN "registration_requires_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "agent_host" AS host
SET "registration_requires_approval" = true
WHERE EXISTS (
	SELECT 1
	FROM "agent_auth" AS runtime
	JOIN "agent_profile" AS profile ON profile."agent_auth_id" = runtime."id"
	WHERE runtime."host_id" = host."id" AND profile."kind" = 'ephemeral'
);
