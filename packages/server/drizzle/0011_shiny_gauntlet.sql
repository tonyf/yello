CREATE TABLE "handle_registry" (
	"handle" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	CONSTRAINT "handleRegistry_owner_type_check" CHECK ("handle_registry"."owner_type" IN ('user', 'organization'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "handleRegistry_owner_uidx" ON "handle_registry" USING btree ("owner_type","owner_id");--> statement-breakpoint
-- Block concurrent legacy writers until the backfill and sync triggers commit.
-- Reads continue; queued writes resume against the newly installed triggers.
LOCK TABLE "user", "organization" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- Backfill first. Any pre-existing user/org collision aborts the migration so an
-- operator can resolve the ambiguous public identity instead of silently picking
-- whichever table happens to win at read time.
INSERT INTO "handle_registry" ("handle", "owner_type", "owner_id")
SELECT lower("username"), 'user', "id" FROM "user"
UNION ALL
SELECT lower("slug"), 'organization', "id" FROM "organization";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_sync_user_handle_registry"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'user' AND "owner_id" = OLD."id";
		RETURN OLD;
	END IF;

	IF TG_OP = 'UPDATE' AND OLD."username" IS NOT DISTINCT FROM NEW."username" THEN
		RETURN NEW;
	END IF;

	IF TG_OP = 'UPDATE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'user' AND "owner_id" = OLD."id";
	END IF;

	INSERT INTO "handle_registry" ("handle", "owner_type", "owner_id")
	VALUES (lower(NEW."username"), 'user', NEW."id");
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_user_handle_registry_sync"
AFTER INSERT OR UPDATE OF "username" OR DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_sync_user_handle_registry"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_sync_organization_handle_registry"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'organization' AND "owner_id" = OLD."id";
		RETURN OLD;
	END IF;

	IF TG_OP = 'UPDATE' AND OLD."slug" IS NOT DISTINCT FROM NEW."slug" THEN
		RETURN NEW;
	END IF;

	IF TG_OP = 'UPDATE' THEN
		DELETE FROM "handle_registry"
		WHERE "owner_type" = 'organization' AND "owner_id" = OLD."id";
	END IF;

	INSERT INTO "handle_registry" ("handle", "owner_type", "owner_id")
	VALUES (lower(NEW."slug"), 'organization', NEW."id");
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "yello_organization_handle_registry_sync"
AFTER INSERT OR UPDATE OF "slug" OR DELETE ON "organization"
FOR EACH ROW
EXECUTE FUNCTION "yello_sync_organization_handle_registry"();
