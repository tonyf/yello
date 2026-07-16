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
CREATE TABLE IF NOT EXISTS "chat_participant_mutation" (
	"id" text PRIMARY KEY NOT NULL,
	"user_a_id" text NOT NULL,
	"user_b_id" text NOT NULL,
	"operation" text NOT NULL,
	"operation_ref" text NOT NULL,
	"process_boot_id" text NOT NULL,
	"process_id" text NOT NULL,
	"process_started_at" timestamp NOT NULL,
	"server_instance_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chatParticipantMutation_sorted_pair_check" CHECK ("chat_participant_mutation"."user_a_id" < "chat_participant_mutation"."user_b_id")
);
--> statement-breakpoint
ALTER TABLE "contact_request" ADD COLUMN IF NOT EXISTS "removed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "contact_request" ADD COLUMN IF NOT EXISTS "removed_by_user_id" text;
--> statement-breakpoint
ALTER TABLE IF EXISTS "chat_send_intent" ADD COLUMN IF NOT EXISTS "relationship_generation" integer;
--> statement-breakpoint
ALTER TABLE IF EXISTS "chat_permission_request" ADD COLUMN IF NOT EXISTS "relationship_generation" integer;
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
DO $$
BEGIN
	IF to_regclass('public.chat_send_intent') IS NOT NULL AND NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'chatSendIntent_relationship_generation_check'
			AND conrelid = to_regclass('public.chat_send_intent')
	) THEN
		ALTER TABLE "chat_send_intent" ADD CONSTRAINT "chatSendIntent_relationship_generation_check"
			CHECK ("relationship_generation" is null or "relationship_generation" > 0);
	END IF;
END $$;
--> statement-breakpoint
DROP INDEX IF EXISTS "chatPermissionRequest_chat_agent_category_value_uidx";
--> statement-breakpoint
DO $$
BEGIN
	IF to_regclass('public.chat_permission_request') IS NOT NULL AND NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'chatPermissionRequest_chat_agent_category_value_generation_uidx'
			AND conrelid = to_regclass('public.chat_permission_request')
	) THEN
		ALTER TABLE "chat_permission_request"
			ADD CONSTRAINT "chatPermissionRequest_chat_agent_category_value_generation_uidx"
			UNIQUE NULLS NOT DISTINCT ("chat_id", "agent_user_id", "category", "value_hash", "relationship_generation");
	END IF;
	IF to_regclass('public.chat_permission_request') IS NOT NULL AND NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'chatPermissionRequest_relationship_generation_check'
			AND conrelid = to_regclass('public.chat_permission_request')
	) THEN
		ALTER TABLE "chat_permission_request"
			ADD CONSTRAINT "chatPermissionRequest_relationship_generation_check"
			CHECK ("relationship_generation" is null or "relationship_generation" > 0);
	END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contactRelationship_user_pair_uidx"
	ON "contact_relationship" USING btree ("user_a_id", "user_b_id");
--> statement-breakpoint
DO $$
BEGIN
	IF to_regclass('public.agent_contact') IS NOT NULL THEN
		INSERT INTO "contact_relationship" (
			"id",
			"user_a_id",
			"user_b_id",
			"generation",
			"status",
			"created_at",
			"updated_at"
		)
		SELECT
			'legacy-contact:' || length(pair."user_a_id") || ':' || pair."user_a_id" || ':' || pair."user_b_id",
			pair."user_a_id",
			pair."user_b_id",
			1,
			'active',
			pair."created_at",
			now()
		FROM (
			SELECT
				least(outbound."agent_user_id", outbound."contact_user_id") AS "user_a_id",
				greatest(outbound."agent_user_id", outbound."contact_user_id") AS "user_b_id",
				min(outbound."created_at") AS "created_at"
			FROM "agent_contact" outbound
			INNER JOIN "agent_contact" reciprocal
				ON reciprocal."agent_user_id" = outbound."contact_user_id"
				AND reciprocal."contact_user_id" = outbound."agent_user_id"
			WHERE outbound."agent_user_id" <> outbound."contact_user_id"
			GROUP BY
				least(outbound."agent_user_id", outbound."contact_user_id"),
				greatest(outbound."agent_user_id", outbound."contact_user_id")
		) pair
		ON CONFLICT DO NOTHING;
	END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	IF to_regclass('public.chat_send_intent') IS NOT NULL
		AND to_regclass('public.chat') IS NOT NULL
		AND EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = 'public' AND table_name = 'chat_send_intent' AND column_name = 'status'
		)
		AND EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = 'public' AND table_name = 'chat_send_intent' AND column_name = 'chat_id'
		) THEN
		UPDATE "chat_send_intent" intent
		SET "relationship_generation" = relationship."generation"
		FROM "chat" chat
		INNER JOIN "contact_relationship" relationship
			ON relationship."user_a_id" = least(chat."user_a_id", chat."user_b_id")
			AND relationship."user_b_id" = greatest(chat."user_a_id", chat."user_b_id")
			AND relationship."status" = 'active'
		LEFT JOIN "agent_ownership" owner_a ON owner_a."agent_user_id" = chat."user_a_id"
		LEFT JOIN "agent_ownership" owner_b ON owner_b."agent_user_id" = chat."user_b_id"
		WHERE intent."chat_id" = chat."id"
			AND intent."status" = 'prepared'
			AND intent."relationship_generation" IS NULL
			AND NOT coalesce(
				(owner_a."owner_type" = 'user' AND owner_b."owner_type" = 'user'
					AND owner_a."owner_user_id" = owner_b."owner_user_id")
				OR (owner_a."owner_type" = 'organization' AND owner_b."owner_type" = 'organization'
					AND owner_a."owner_org_id" = owner_b."owner_org_id"),
				false
			);
	END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	IF to_regclass('public.chat_permission_request') IS NOT NULL
		AND to_regclass('public.chat') IS NOT NULL THEN
		UPDATE "chat_permission_request" permission_request
		SET "relationship_generation" = relationship."generation"
		FROM "chat" chat
		INNER JOIN "contact_relationship" relationship
			ON relationship."user_a_id" = least(chat."user_a_id", chat."user_b_id")
			AND relationship."user_b_id" = greatest(chat."user_a_id", chat."user_b_id")
			AND relationship."status" = 'active'
		LEFT JOIN "agent_ownership" owner_a ON owner_a."agent_user_id" = chat."user_a_id"
		LEFT JOIN "agent_ownership" owner_b ON owner_b."agent_user_id" = chat."user_b_id"
		WHERE permission_request."chat_id" = chat."id"
			AND permission_request."relationship_generation" IS NULL
			AND NOT coalesce(
				(owner_a."owner_type" = 'user' AND owner_b."owner_type" = 'user'
					AND owner_a."owner_user_id" = owner_b."owner_user_id")
				OR (owner_a."owner_type" = 'organization' AND owner_b."owner_type" = 'organization'
					AND owner_a."owner_org_id" = owner_b."owner_org_id"),
				false
			);
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contactRelationshipMutation_relationship_idx"
	ON "contact_relationship_mutation" USING btree ("relationship_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chatParticipantMutation_userA_idx"
	ON "chat_participant_mutation" USING btree ("user_a_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chatParticipantMutation_userB_idx"
	ON "chat_participant_mutation" USING btree ("user_b_id");
