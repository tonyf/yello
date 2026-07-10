CREATE TABLE "agent_ownership" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_user_id" text NOT NULL,
	"owner_type" text NOT NULL,
	"owner_user_id" text,
	"owner_org_id" text,
	"team_id" text,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agentOwnership_owner_scope_check" CHECK (("agent_ownership"."owner_type" = 'user' AND "agent_ownership"."owner_user_id" IS NOT NULL AND "agent_ownership"."owner_org_id" IS NULL) OR ("agent_ownership"."owner_type" = 'organization' AND "agent_ownership"."owner_org_id" IS NOT NULL AND "agent_ownership"."owner_user_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "agent_visibility_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_user_id" text NOT NULL,
	"audience_org_id" text NOT NULL,
	"granted_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_owner_org_id_organization_id_fk" FOREIGN KEY ("owner_org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_visibility_grant" ADD CONSTRAINT "agent_visibility_grant_agent_user_id_user_id_fk" FOREIGN KEY ("agent_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_visibility_grant" ADD CONSTRAINT "agent_visibility_grant_audience_org_id_organization_id_fk" FOREIGN KEY ("audience_org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_visibility_grant" ADD CONSTRAINT "agent_visibility_grant_granted_by_user_id_user_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agentOwnership_agentUserId_uidx" ON "agent_ownership" USING btree ("agent_user_id");--> statement-breakpoint
CREATE INDEX "agentOwnership_ownerUserId_idx" ON "agent_ownership" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "agentOwnership_ownerOrgId_idx" ON "agent_ownership" USING btree ("owner_org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agentVisibilityGrant_agent_audience_uidx" ON "agent_visibility_grant" USING btree ("agent_user_id","audience_org_id");--> statement-breakpoint
CREATE INDEX "agentVisibilityGrant_audienceOrgId_idx" ON "agent_visibility_grant" USING btree ("audience_org_id");--> statement-breakpoint
DO $$
DECLARE
	legacy_agent record;
	legacy_owner_id text;
BEGIN
	FOR legacy_agent IN
		SELECT m."user_id" AS agent_user_id, m."organization_id" AS organization_id
		FROM "member" m
		JOIN "user" u ON u."id" = m."user_id"
		WHERE u."role" = 'agent'
	LOOP
		SELECT m."user_id"
		INTO legacy_owner_id
		FROM "member" m
		WHERE m."organization_id" = legacy_agent.organization_id
			AND 'owner' = ANY(string_to_array(replace(m."role", ' ', ''), ','))
		ORDER BY m."created_at", m."id"
		LIMIT 1;

		IF legacy_owner_id IS NULL THEN
			RAISE EXCEPTION 'Cannot backfill agent %: legacy organization % has no owner', legacy_agent.agent_user_id, legacy_agent.organization_id;
		END IF;

		INSERT INTO "agent_ownership" (
			"id", "agent_user_id", "owner_type", "owner_user_id", "owner_org_id", "team_id",
			"created_by_user_id", "created_at", "updated_at"
		) VALUES (
			'legacy-' || md5(legacy_agent.agent_user_id), legacy_agent.agent_user_id, 'user', legacy_owner_id,
			NULL, NULL, legacy_owner_id, now(), now()
		)
		ON CONFLICT ("agent_user_id") DO NOTHING;
	END LOOP;
END $$;--> statement-breakpoint
UPDATE "organization" o
SET "metadata" = jsonb_set(
	CASE WHEN o."metadata" IS NULL OR o."metadata" = '' THEN '{}'::jsonb ELSE o."metadata"::jsonb END,
	'{dissolved}',
	'true'::jsonb
)::text
WHERE EXISTS (
	SELECT 1
	FROM "member" m
	JOIN "user" u ON u."id" = m."user_id"
	WHERE m."organization_id" = o."id" AND u."role" = 'agent'
);--> statement-breakpoint
DELETE FROM "member"
WHERE "user_id" IN (SELECT "id" FROM "user" WHERE "role" = 'agent');
