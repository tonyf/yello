CREATE TABLE "chat_message_rejection" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"author_user_id" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"client_message_id" text,
	"reason" text NOT NULL,
	"categories" text,
	"permission_request_ids" text,
	"detail" text,
	"redacted_content" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_message_rejection" ADD CONSTRAINT "chat_message_rejection_recipient_user_id_user_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chatMessageRejection_chat_author_idx" ON "chat_message_rejection" USING btree ("chat_id","author_user_id");--> statement-breakpoint
CREATE INDEX "chatMessageRejection_expiresAt_idx" ON "chat_message_rejection" USING btree ("expires_at");