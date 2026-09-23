-- Prevent the old server from restoring a sliding deadline during Railway's
-- deployment overlap. Future policy changes can remove this guard in a later
-- migration.
CREATE FUNCTION agent_auth_clear_active_expiry()
RETURNS trigger AS $$
BEGIN
	IF NEW."status" = 'active' THEN
		NEW."expires_at" := NULL;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER agent_auth_clear_active_expiry_trigger
BEFORE INSERT OR UPDATE OF "status", "expires_at" ON "agent_auth"
FOR EACH ROW EXECUTE FUNCTION agent_auth_clear_active_expiry();

-- Preserve runtimes that are still authorized when age-based expiry is
-- disabled. A past deadline is already effective and is deliberately not
-- revived; revoked and expired statuses are also left untouched.
UPDATE "agent_auth"
SET "expires_at" = NULL,
	"updated_at" = CURRENT_TIMESTAMP
WHERE "status" = 'active'
	AND "expires_at" > CURRENT_TIMESTAMP;

-- Agent Auth also stores the sliding session deadline on the host. An active
-- host can already have a past timestamp while its agent still works, so
-- clear every active host deadline. Host status remains authoritative.
CREATE FUNCTION agent_host_clear_active_expiry()
RETURNS trigger AS $$
BEGIN
	IF NEW."status" = 'active' THEN
		NEW."expires_at" := NULL;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER agent_host_clear_active_expiry_trigger
BEFORE INSERT OR UPDATE OF "status", "expires_at" ON "agent_host"
FOR EACH ROW EXECUTE FUNCTION agent_host_clear_active_expiry();

UPDATE "agent_host"
SET "expires_at" = NULL,
	"updated_at" = CURRENT_TIMESTAMP
WHERE "status" = 'active'
	AND "expires_at" IS NOT NULL;
