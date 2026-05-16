CREATE TABLE "account_signup_invite" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by_user_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"accepted_by_user_id" text,
	"accepted_at" timestamp,
	"reserved_by" text,
	"reserved_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "account_signup_invite" ADD CONSTRAINT "account_signup_invite_invited_by_user_id_user_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_signup_invite" ADD CONSTRAINT "account_signup_invite_accepted_by_user_id_user_id_fk" FOREIGN KEY ("accepted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accountSignupInvite_tokenHash_uidx" ON "account_signup_invite" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "accountSignupInvite_email_status_idx" ON "account_signup_invite" USING btree ("email","status");--> statement-breakpoint
CREATE INDEX "accountSignupInvite_invitedByUserId_idx" ON "account_signup_invite" USING btree ("invited_by_user_id");--> statement-breakpoint
CREATE INDEX "accountSignupInvite_status_idx" ON "account_signup_invite" USING btree ("status");
