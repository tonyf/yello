-- One-time recovery for runtimes whose entire grant set was deleted by the
-- former reactivation behavior. A runtime with any grant row (including a
-- denied or revoked row) is deliberately left alone.
--
-- The owner accepted the temporary policy of restoring CLI defaults for this
-- small affected population. Recovery is recorded in reason, while granted_by
-- remains NULL because no owner performed an individual grant action. This
-- does not change host budgets or the registration approval gate.
DO $$
BEGIN
	-- Serialize against live grant writes while testing for an empty set.
	LOCK TABLE "agent_capability_grant" IN SHARE ROW EXCLUSIVE MODE;

	INSERT INTO "agent_capability_grant" (
		"agent_id", "capability", "created_at", "updated_at", "status", "reason"
	)
	SELECT
		runtime."id", defaults."capability",
		CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'active',
		'One-time recovery of empty grants after reactivation defect'
	FROM "agent_auth" AS runtime
	JOIN "agent_host" AS host
		ON host."id" = runtime."host_id"
		AND host."user_id" = runtime."user_id"
		AND host."status" = 'active'
	JOIN "agent_profile" AS profile
		ON profile."agent_auth_id" = runtime."id"
		AND profile."user_id" = runtime."user_id"
	CROSS JOIN (VALUES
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
	) AS defaults("capability")
	WHERE runtime."status" IN ('active', 'expired')
		AND runtime."user_id" IS NOT NULL
		AND NOT EXISTS (
			SELECT 1 FROM "agent_capability_grant" AS existing
			WHERE existing."agent_id" = runtime."id"
		);
END $$;
