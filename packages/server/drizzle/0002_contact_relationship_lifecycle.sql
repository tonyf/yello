CREATE TABLE IF NOT EXISTS "contact_relationship" (
	"id" text PRIMARY KEY NOT NULL,
	"user_a_id" text NOT NULL,
	"user_b_id" text NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'removed' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "contactRelationship_sorted_pair_check" CHECK ("contact_relationship"."user_a_id" < "contact_relationship"."user_b_id"),
	CONSTRAINT "contactRelationship_generation_check" CHECK ("contact_relationship"."generation" >= 0),
	CONSTRAINT "contactRelationship_status_check" CHECK ("contact_relationship"."status" IN ('active', 'removing', 'removed'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contact_relationship_mutation" (
	"id" text PRIMARY KEY NOT NULL,
	"relationship_id" text NOT NULL,
	"generation" integer NOT NULL,
	"operation" text NOT NULL,
	"operation_ref" text NOT NULL,
	"process_boot_id" text NOT NULL,
	"process_id" text NOT NULL,
	"process_started_at" timestamp NOT NULL,
	"server_instance_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "contactRelationshipMutation_generation_check" CHECK ("contact_relationship_mutation"."generation" > 0)
);
--> statement-breakpoint
ALTER TABLE "contact_request" ADD COLUMN IF NOT EXISTS "removed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "contact_request" ADD COLUMN IF NOT EXISTS "removed_by_user_id" text;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'contact_relationship_user_a_id_user_id_fk'
	) THEN
		ALTER TABLE "contact_relationship" ADD CONSTRAINT "contact_relationship_user_a_id_user_id_fk"
			FOREIGN KEY ("user_a_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'contact_relationship_user_b_id_user_id_fk'
	) THEN
		ALTER TABLE "contact_relationship" ADD CONSTRAINT "contact_relationship_user_b_id_user_id_fk"
			FOREIGN KEY ("user_b_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'contact_request_removed_by_user_id_user_id_fk'
	) THEN
		ALTER TABLE "contact_request" ADD CONSTRAINT "contact_request_removed_by_user_id_user_id_fk"
			FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contactRelationship_user_pair_uidx"
	ON "contact_relationship" USING btree ("user_a_id", "user_b_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contactRelationshipMutation_relationship_idx"
	ON "contact_relationship_mutation" USING btree ("relationship_id");
