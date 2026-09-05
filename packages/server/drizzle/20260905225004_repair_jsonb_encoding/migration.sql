-- Older prepared Bun SQL writes encoded these containers as JSON strings.
-- Unwrap only affected rows; correctly encoded objects/arrays and SQL NULL stay unchanged.
UPDATE "chat_message_delivery"
SET "message" = ("message" #>> '{}')::jsonb
WHERE jsonb_typeof("message") = 'string';
--> statement-breakpoint
UPDATE "chat_message_delivery"
SET "append" = ("append" #>> '{}')::jsonb
WHERE jsonb_typeof("append") = 'string';
--> statement-breakpoint
UPDATE "chat_message_delivery"
SET "pendingRevealGrantIds" = ("pendingRevealGrantIds" #>> '{}')::jsonb
WHERE jsonb_typeof("pendingRevealGrantIds") = 'string';
--> statement-breakpoint
UPDATE "chat_policy"
SET "policy" = ("policy" #>> '{}')::jsonb
WHERE jsonb_typeof("policy") = 'string';
--> statement-breakpoint
UPDATE "connection_preference"
SET "policy" = ("policy" #>> '{}')::jsonb
WHERE jsonb_typeof("policy") = 'string';
--> statement-breakpoint
UPDATE "connection_request"
SET "policy" = ("policy" #>> '{}')::jsonb
WHERE jsonb_typeof("policy") = 'string';
