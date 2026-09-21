CREATE TABLE "chat_deletion" (
	"chat_id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_deletion_next_attempt_idx" ON "chat_deletion" ("next_attempt_at");
--> statement-breakpoint
CREATE FUNCTION enqueue_chat_storage_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO chat_deletion (chat_id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER enqueue_chat_storage_deletion
AFTER DELETE ON chat FOR EACH ROW EXECUTE FUNCTION enqueue_chat_storage_deletion();
