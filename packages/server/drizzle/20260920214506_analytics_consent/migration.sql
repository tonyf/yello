CREATE TABLE "analytics_consent_record" (
	"revision" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"choice" text NOT NULL,
	"version" text NOT NULL,
	"wording" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_deletion" (
	"distinct_id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_preference" (
	"user_id" uuid PRIMARY KEY,
	"choice" text NOT NULL,
	"version" text NOT NULL,
	"revision" uuid NOT NULL,
	"distinct_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "analytics_deletion_next_attempt_idx" ON "analytics_deletion" ("next_attempt_at");--> statement-breakpoint
ALTER TABLE "analytics_consent_record" ADD CONSTRAINT "analytics_consent_record_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "analytics_preference" ADD CONSTRAINT "analytics_preference_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- Keep retired grant IDs until the provider accepts deletion. Capture holds
-- the preference lock until ingestion responds, serializing it with withdrawal.
CREATE FUNCTION enqueue_analytics_preference_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.distinct_id IS NOT NULL AND (TG_OP = 'DELETE' OR OLD.distinct_id IS DISTINCT FROM NEW.distinct_id) THEN
    INSERT INTO analytics_deletion (distinct_id) VALUES (OLD.distinct_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER enqueue_analytics_preference_deletion AFTER UPDATE OR DELETE ON analytics_preference
FOR EACH ROW EXECUTE FUNCTION enqueue_analytics_preference_deletion();
--> statement-breakpoint
CREATE FUNCTION enqueue_legacy_analytics_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO analytics_deletion (distinct_id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER enqueue_legacy_analytics_deletion AFTER DELETE ON "user"
FOR EACH ROW EXECUTE FUNCTION enqueue_legacy_analytics_deletion();
