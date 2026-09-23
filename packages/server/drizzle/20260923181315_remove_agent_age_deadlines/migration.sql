-- Preserve runtimes that are still authorized when age-based expiry is
-- disabled. A past deadline is already effective and is deliberately not
-- revived; revoked and expired statuses are also left untouched.
UPDATE "agent_auth"
SET "expires_at" = NULL,
	"updated_at" = CURRENT_TIMESTAMP
WHERE "status" = 'active'
	AND "expires_at" > CURRENT_TIMESTAMP;
