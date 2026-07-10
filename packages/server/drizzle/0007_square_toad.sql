CREATE TABLE "team" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "team_member" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "device_code" DROP CONSTRAINT "device_code_user_id_user_id_fk";
--> statement-breakpoint
DROP INDEX "deviceCode_deviceCode_idx";--> statement-breakpoint
DROP INDEX "deviceCode_userCode_idx";--> statement-breakpoint
DROP INDEX "deviceCode_userId_idx";--> statement-breakpoint
DROP INDEX "deviceCode_status_idx";--> statement-breakpoint
DO $$
DECLARE
	legacy_user record;
	candidate text;
	suffix integer;
BEGIN
	FOR legacy_user IN SELECT "id" FROM "user" WHERE "username" IS NULL OR btrim("username") = '' ORDER BY "id"
	LOOP
		suffix := 0;
		LOOP
			candidate := 'legacy-' || substring(md5(legacy_user."id" || ':' || suffix::text), 1, 24);
			EXIT WHEN NOT EXISTS (SELECT 1 FROM "user" WHERE "username" = candidate)
				AND NOT EXISTS (SELECT 1 FROM "organization" WHERE "slug" = candidate);
			suffix := suffix + 1;
		END LOOP;
		UPDATE "user" SET "username" = candidate WHERE "id" = legacy_user."id";
	END LOOP;
END $$;--> statement-breakpoint
DROP INDEX "user_username_uidx";--> statement-breakpoint
ALTER TABLE "user" ALTER COLUMN "username" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "team_id" text;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "active_team_id" text;--> statement-breakpoint
ALTER TABLE "team" ADD CONSTRAINT "team_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member" ADD CONSTRAINT "team_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_organizationId_idx" ON "team" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "teamMember_teamId_idx" ON "team_member" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "teamMember_userId_idx" ON "team_member" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "agent_ownership" ADD CONSTRAINT "agent_ownership_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_username_unique" UNIQUE("username");
