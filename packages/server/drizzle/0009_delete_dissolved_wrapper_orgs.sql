-- One-shot cleanup for databases that ran migration 0004's tombstone step:
-- pre-launch there is no compat surface, so legacy wrapper organizations are
-- deleted outright instead of being filtered at runtime. Cascades remove their
-- member rows and any visibility grants that targeted them. No-op on fresh
-- databases.
DELETE FROM "organization"
WHERE "metadata" IS NOT NULL
	AND "metadata" <> ''
	AND ("metadata"::jsonb ->> 'dissolved') = 'true';
