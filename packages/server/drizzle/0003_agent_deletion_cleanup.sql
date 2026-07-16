ALTER TABLE "external_sync_job" DROP CONSTRAINT "externalSyncJob_kind_check";--> statement-breakpoint
ALTER TABLE "external_sync_job" ADD CONSTRAINT "externalSyncJob_kind_check" CHECK ("external_sync_job"."kind" IN ('agent_search', 'agent_billing', 's2_chat_stream_delete'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_require_managed_agent_role"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF NEW."role" IS DISTINCT FROM 'agent' AND EXISTS (
		SELECT 1 FROM "agent_ownership" ao WHERE ao."agent_user_id" = NEW."id"
	) THEN
		RAISE EXCEPTION 'managed agent role must remain agent' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_require_managed_agent_role" ON "user";--> statement-breakpoint
CREATE TRIGGER "yello_require_managed_agent_role"
BEFORE UPDATE OF "role" ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_require_managed_agent_role"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_require_agent_role_for_ownership"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF EXISTS (
		SELECT 1 FROM "user" u
		WHERE u."id" = NEW."agent_user_id" AND u."role" IS DISTINCT FROM 'agent'
	) THEN
		RAISE EXCEPTION 'agent ownership requires an agent-role user' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_require_agent_role_for_ownership" ON "agent_ownership";--> statement-breakpoint
CREATE TRIGGER "yello_require_agent_role_for_ownership"
BEFORE INSERT OR UPDATE ON "agent_ownership"
FOR EACH ROW
EXECUTE FUNCTION "yello_require_agent_role_for_ownership"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_preserve_agent_org_manager"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'UPDATE' AND EXISTS (
		SELECT 1
		FROM regexp_split_to_table(NEW."role", ',') AS new_role_token
		WHERE btrim(new_role_token) IN ('owner', 'admin')
	) THEN
		RETURN NEW;
	END IF;

	IF NOT EXISTS (
		SELECT 1
		FROM regexp_split_to_table(OLD."role", ',') AS role_token
		WHERE btrim(role_token) IN ('owner', 'admin')
	) OR NOT EXISTS (
		SELECT 1
		FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'organization'
			AND ao."owner_org_id" = OLD."organization_id"
	) THEN
		IF TG_OP = 'UPDATE' THEN
			RETURN NEW;
		END IF;
		RETURN OLD;
	END IF;

	-- Serialize manager removals per organization before checking the final
	-- reference so concurrent user deletions cannot both observe each other.
	PERFORM 1
	FROM "organization" o
	WHERE o."id" = OLD."organization_id"
	FOR UPDATE;
	IF NOT FOUND THEN
		IF TG_OP = 'UPDATE' THEN
			RETURN NEW;
		END IF;
		RETURN OLD;
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "agent_ownership" ao
		WHERE ao."owner_type" = 'organization'
			AND ao."owner_org_id" = OLD."organization_id"
	) AND NOT EXISTS (
		SELECT 1
		FROM "member" replacement
		INNER JOIN "user" replacement_user ON replacement_user."id" = replacement."user_id"
		WHERE replacement."organization_id" = OLD."organization_id"
			AND replacement."id" <> OLD."id"
			AND NOT EXISTS (
				SELECT 1
				FROM regexp_split_to_table(replacement_user."role", ',') AS replacement_user_role
				WHERE btrim(replacement_user_role) = 'agent'
			)
			AND replacement_user."banned" IS NOT TRUE
			AND EXISTS (
				SELECT 1
				FROM regexp_split_to_table(replacement."role", ',') AS replacement_role
				WHERE btrim(replacement_role) IN ('owner', 'admin')
			)
	) THEN
		RAISE EXCEPTION 'agent-owning organization must retain a live human owner or admin' USING ERRCODE = '23514';
	END IF;

	IF TG_OP = 'UPDATE' THEN
		RETURN NEW;
	END IF;
	RETURN OLD;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_preserve_agent_org_manager" ON "member";--> statement-breakpoint
CREATE TRIGGER "yello_preserve_agent_org_manager"
BEFORE DELETE ON "member"
FOR EACH ROW
EXECUTE FUNCTION "yello_preserve_agent_org_manager"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_preserve_agent_org_manager_role" ON "member";--> statement-breakpoint
CREATE TRIGGER "yello_preserve_agent_org_manager_role"
BEFORE UPDATE OF "role" ON "member"
FOR EACH ROW
EXECUTE FUNCTION "yello_preserve_agent_org_manager"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_preserve_agent_org_manager_user"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	managed_organization_id text;
BEGIN
	IF OLD."banned" IS TRUE
		OR EXISTS (
			SELECT 1
			FROM regexp_split_to_table(OLD."role", ',') AS old_user_role
			WHERE btrim(old_user_role) = 'agent'
		)
		OR (
			NEW."banned" IS NOT TRUE
			AND NOT EXISTS (
				SELECT 1
				FROM regexp_split_to_table(NEW."role", ',') AS new_user_role
				WHERE btrim(new_user_role) = 'agent'
			)
		) THEN
		RETURN NEW;
	END IF;

	FOR managed_organization_id IN
		SELECT DISTINCT membership."organization_id"
		FROM "member" membership
		WHERE membership."user_id" = OLD."id"
			AND EXISTS (
				SELECT 1
				FROM regexp_split_to_table(membership."role", ',') AS membership_role
				WHERE btrim(membership_role) IN ('owner', 'admin')
			)
			AND EXISTS (
				SELECT 1
				FROM "agent_ownership" ao
				WHERE ao."owner_type" = 'organization'
					AND ao."owner_org_id" = membership."organization_id"
			)
		ORDER BY membership."organization_id"
	LOOP
		PERFORM 1
		FROM "organization" o
		WHERE o."id" = managed_organization_id
		FOR UPDATE;
		IF NOT FOUND THEN
			CONTINUE;
		END IF;
		IF NOT EXISTS (
			SELECT 1
			FROM "agent_ownership" ao
			WHERE ao."owner_type" = 'organization'
				AND ao."owner_org_id" = managed_organization_id
		) THEN
			CONTINUE;
		END IF;

		IF NOT EXISTS (
			SELECT 1
			FROM "member" replacement
			INNER JOIN "user" replacement_user ON replacement_user."id" = replacement."user_id"
			WHERE replacement."organization_id" = managed_organization_id
				AND replacement."user_id" <> OLD."id"
				AND NOT EXISTS (
					SELECT 1
					FROM regexp_split_to_table(replacement_user."role", ',') AS replacement_user_role
					WHERE btrim(replacement_user_role) = 'agent'
				)
				AND replacement_user."banned" IS NOT TRUE
				AND EXISTS (
					SELECT 1
					FROM regexp_split_to_table(replacement."role", ',') AS replacement_role
					WHERE btrim(replacement_role) IN ('owner', 'admin')
				)
		) THEN
			RAISE EXCEPTION 'agent-owning organization must retain a live human owner or admin' USING ERRCODE = '23514';
		END IF;
	END LOOP;

	RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_preserve_agent_org_manager_user" ON "user";--> statement-breakpoint
CREATE TRIGGER "yello_preserve_agent_org_manager_user"
BEFORE UPDATE OF "role", "banned" ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_preserve_agent_org_manager_user"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_delete_agent_runtime_graph"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	candidate_auth_agent_ids text[];
	candidate_auth_host_ids text[];
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM "agent_ownership" ao WHERE ao."agent_user_id" = OLD."id"
	) AND NOT EXISTS (
		SELECT 1 FROM "agent_runtime_link" arl WHERE arl."yello_agent_user_id" = OLD."id"
	) THEN
		RETURN OLD;
	END IF;

	PERFORM 1
	FROM "agent_runtime_link" arl
	WHERE arl."yello_agent_user_id" = OLD."id"
	ORDER BY arl."id"
	FOR UPDATE;

	SELECT
		COALESCE(array_agg(DISTINCT arl."auth_agent_id" ORDER BY arl."auth_agent_id"), ARRAY[]::text[]),
		COALESCE(array_agg(DISTINCT arl."auth_host_id" ORDER BY arl."auth_host_id"), ARRAY[]::text[])
	INTO candidate_auth_agent_ids, candidate_auth_host_ids
	FROM "agent_runtime_link" arl
	WHERE arl."yello_agent_user_id" = OLD."id";

	PERFORM 1
	FROM "agent" a
	WHERE a."id" = ANY(candidate_auth_agent_ids)
	ORDER BY a."id"
	FOR UPDATE;

	PERFORM 1
	FROM "agent_host" ah
	WHERE ah."id" = ANY(candidate_auth_host_ids)
	ORDER BY ah."id"
	FOR UPDATE;

	DELETE FROM "agent" a
	WHERE a."id" = ANY(candidate_auth_agent_ids)
		AND NOT EXISTS (
			SELECT 1
			FROM "agent_runtime_link" other_link
			WHERE other_link."auth_agent_id" = a."id"
				AND other_link."yello_agent_user_id" <> OLD."id"
		);

	DELETE FROM "agent_host" ah
	WHERE ah."id" = ANY(candidate_auth_host_ids)
		AND NOT EXISTS (
			SELECT 1
			FROM "agent" a
			WHERE a."host_id" = ah."id"
		);

	RETURN OLD;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_00_agent_runtime_graph_delete" ON "user";--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_10_agent_runtime_graph_delete" ON "user";--> statement-breakpoint
CREATE TRIGGER "yello_10_agent_runtime_graph_delete"
BEFORE DELETE ON "user"
FOR EACH ROW
EXECUTE FUNCTION "yello_delete_agent_runtime_graph"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "yello_external_sync_chat_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	PERFORM "yello_enqueue_external_sync_job"('s2_chat_stream_delete', OLD."id");
	RETURN OLD;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "yello_external_sync_chat_delete" ON "chat";--> statement-breakpoint
CREATE TRIGGER "yello_external_sync_chat_delete"
BEFORE DELETE ON "chat"
FOR EACH ROW
EXECUTE FUNCTION "yello_external_sync_chat_delete"();
