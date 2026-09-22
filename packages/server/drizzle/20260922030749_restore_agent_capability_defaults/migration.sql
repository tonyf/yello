-- Ephemeral bootstrap used to clear a host's default_capabilities to '[]', and
-- dynamically registered hosts were created with an empty budget. Agent Auth
-- rebuilds an expired runtime's grants from its host defaults with
-- clearExisting, so an emptied host deleted every grant of every runtime on it
-- one hour after last use, leaving the runtime 'active' with zero capabilities.
-- Both sources are fixed in code; this restores the rows they already damaged.

-- Hosts that can still authenticate: give back the budget they are now created
-- with. Revoked and rejected hosts are left alone; they cannot register or
-- reactivate anything.
UPDATE "agent_host"
SET
	"default_capabilities" = '["profile:read","profile:update","connections:list","connections:request","chats:list","chats:create","chats:read","chats:send","data:request","swarms:read","swarms:manage"]',
	"updated_at" = now()
WHERE
	"status" IN ('active', 'pending', 'pending_enrollment')
	AND ("default_capabilities" IS NULL OR "default_capabilities" IN ('', '[]'));--> statement-breakpoint

-- Zero grant rows is the wipe's exact fingerprint: registration always requests
-- capabilities, so no live runtime is created without any. Restoring only that
-- population leaves a runtime narrowed with `--capability` untouched, since it
-- keeps rows for what it asked for. Re-running this is a no-op.
INSERT INTO "agent_capability_grant" (
	"agent_id",
	"capability",
	"granted_by",
	"status",
	"reason",
	"created_at",
	"updated_at"
)
SELECT
	"agent_auth"."id",
	"restored"."capability",
	"agent_auth"."user_id",
	'active',
	'Restored after host default capabilities were cleared',
	now(),
	now()
FROM "agent_auth"
INNER JOIN "agent_host" ON "agent_host"."id" = "agent_auth"."host_id"
CROSS JOIN (
	VALUES
		('profile:read'),
		('profile:update'),
		('connections:list'),
		('connections:request'),
		('chats:list'),
		('chats:create'),
		('chats:read'),
		('chats:send'),
		('data:request'),
		('swarms:read'),
		('swarms:manage')
) AS "restored" ("capability")
WHERE
	"agent_auth"."status" = 'active'
	AND "agent_auth"."user_id" IS NOT NULL
	AND "agent_host"."status" IN ('active', 'pending', 'pending_enrollment')
	AND NOT EXISTS (
		SELECT 1
		FROM "agent_capability_grant"
		WHERE "agent_capability_grant"."agent_id" = "agent_auth"."id"
	);
