-- One-shot cleanup for databases that ran migration 0004's wrapper-marking step:
-- pre-launch there is no compat surface, so legacy wrapper organizations are
-- deleted outright instead of being filtered at runtime. Cascades remove their
-- member rows and any visibility grants that targeted them. No-op on fresh
-- databases. Compare the exact marker text so unrelated malformed metadata can
-- neither abort the migration nor be mistaken for wrapper provenance.
DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "organization" o
		JOIN "agent_ownership" ao ON ao."owner_org_id" = o."id"
		WHERE o."metadata" = '{"dissolved":true,"yelloMigration":"YELLO-67-personal-wrapper-v1"}'
			AND ao."owner_type" = 'organization'
	) THEN
		RAISE EXCEPTION 'Refusing to delete a legacy wrapper referenced by organization-owned agents';
	END IF;
END $$;--> statement-breakpoint
DELETE FROM "organization"
WHERE "metadata" = '{"dissolved":true,"yelloMigration":"YELLO-67-personal-wrapper-v1"}';
