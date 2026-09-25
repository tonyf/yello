ALTER TABLE "chat_retention" ADD COLUMN "leaseToken" uuid;
--> statement-breakpoint
-- A re-enqueue invalidates any in-flight worker's lease so its completion cannot overwrite it.
CREATE OR REPLACE FUNCTION enqueue_chat_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.storage IS NOT NULL THEN
    INSERT INTO chat_retention ("chatId") VALUES (NEW.id)
      ON CONFLICT ("chatId") DO UPDATE SET "nextCheckAt" = now(), attempts = 0, "leaseToken" = NULL;
  END IF;
  RETURN NEW;
END;
$$;
