CREATE TABLE "analytics_agent_identity" (
	"agent_profile_id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "analytics_agent_identity" ADD CONSTRAINT "analytics_agent_identity_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE FUNCTION register_analytics_agent_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO analytics_agent_identity (agent_profile_id, user_id)
    VALUES (NEW.id, NEW.user_id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER register_analytics_agent_identity AFTER INSERT ON agent_profile
FOR EACH ROW EXECUTE FUNCTION register_analytics_agent_identity();
--> statement-breakpoint
-- No FK to agent_profile: routine ephemeral retirement must not lose the
-- ownership needed to erase that agent's analytics on account closure.
INSERT INTO analytics_agent_identity (agent_profile_id, user_id)
SELECT id, user_id FROM agent_profile ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE FUNCTION enqueue_agent_analytics_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO analytics_deletion (distinct_id) VALUES (OLD.agent_profile_id)
    ON CONFLICT (distinct_id) DO UPDATE SET status = 'pending', attempts = 0, next_attempt_at = now();
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER enqueue_agent_analytics_deletion AFTER DELETE ON analytics_agent_identity
FOR EACH ROW EXECUTE FUNCTION enqueue_agent_analytics_deletion();

--> statement-breakpoint
-- An old accepted legacy-browser deletion must not swallow a later account
-- closure after that live user's stable ID has been deliberately reused.
CREATE OR REPLACE FUNCTION enqueue_legacy_analytics_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO analytics_deletion (distinct_id) VALUES (OLD.id)
    ON CONFLICT (distinct_id) DO UPDATE SET status = 'pending', attempts = 0, next_attempt_at = now();
  RETURN OLD;
END;
$$;
