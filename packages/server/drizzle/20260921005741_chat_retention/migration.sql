CREATE TABLE "chat_retention" (
	"chatId" uuid PRIMARY KEY,
	"nextCheckAt" timestamp DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_retention_nextCheckAt_idx" ON "chat_retention" ("nextCheckAt");--> statement-breakpoint
ALTER TABLE "chat_retention" ADD CONSTRAINT "chat_retention_chatId_chat_id_fkey" FOREIGN KEY ("chatId") REFERENCES "chat"("id") ON DELETE CASCADE;
--> statement-breakpoint
INSERT INTO "chat_retention" ("chatId") SELECT id FROM chat WHERE storage IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION enqueue_chat_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.storage IS NOT NULL THEN
    INSERT INTO chat_retention ("chatId") VALUES (NEW.id)
      ON CONFLICT ("chatId") DO UPDATE SET "nextCheckAt" = now(), attempts = 0;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER enqueue_chat_retention
AFTER INSERT OR UPDATE OF storage ON chat FOR EACH ROW EXECUTE FUNCTION enqueue_chat_retention();
