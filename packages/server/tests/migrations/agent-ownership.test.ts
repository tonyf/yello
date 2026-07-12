import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const baselineFilename = "0000_initial.sql";

async function applyBaseline(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, baselineFilename), "utf8"));
}

async function insertUser(pglite: PGlite, id: string, username: string, role: "user" | "agent" = "user") {
	await pglite.query(`INSERT INTO "user" ("id", "name", "email", "username", "role") VALUES ($1, $2, $3, $4, $5)`, [
		id,
		id,
		`${id}@example.test`,
		username,
		role,
	]);
}

async function insertOrganization(pglite: PGlite, id: string, slug: string) {
	await pglite.query(`INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES ($1, $2, $3, now())`, [
		id,
		id,
		slug,
	]);
}

describe("fresh database baseline", () => {
	let pglite: PGlite;

	beforeEach(async () => {
		pglite = await PGlite.create();
	});

	afterEach(async () => {
		await pglite.close();
	});

	test("contains one migration and one matching schema snapshot", () => {
		const sqlFiles = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql"));
		const snapshotFiles = readdirSync(join(migrationsDir, "meta")).filter((file) => file.endsWith("_snapshot.json"));
		const journal = JSON.parse(readFileSync(join(migrationsDir, "meta/_journal.json"), "utf8")) as {
			entries: Array<{ idx: number; tag: string }>;
		};

		expect(sqlFiles).toEqual([baselineFilename]);
		expect(snapshotFiles).toEqual(["0000_snapshot.json"]);
		expect(journal.entries).toEqual([
			{ idx: 0, version: "7", when: expect.any(Number), tag: "0000_initial", breakpoints: true },
		]);
	});

	test("boots the complete final schema without upgrade or backfill SQL", async () => {
		const sql = readFileSync(join(migrationsDir, baselineFilename), "utf8");
		expect(sql).not.toContain("YELLO_67");
		expect(sql).not.toContain("LOCK TABLE");
		expect(sql).not.toMatch(/INSERT INTO "handle_registry"[\s\S]+SELECT/);

		await applyBaseline(pglite);

		const tables = await pglite.query<{ table_name: string }>(
			`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
		);
		expect(tables.rows.map((row) => row.table_name)).toEqual(
			expect.arrayContaining(["agent_ownership", "agent_visibility_grant", "handle_registry", "team", "user"]),
		);
	});

	test("omits owner-model compatibility columns", async () => {
		await applyBaseline(pglite);
		const removedFromTables = [
			"agent_contact",
			"agent_runtime_link",
			"agent_webhook_delivery_attempt",
			"agent_webhook_endpoint",
			"chat",
			"chat_message_rejection",
			"chat_permission_request",
			"chat_policy",
			"chat_share_grant",
			"friend_request",
		];
		const columns = await pglite.query<{ table_name: string }>(
			`SELECT table_name
			 FROM information_schema.columns
			 WHERE column_name = 'organization_id' AND table_name = ANY($1::text[])
			 ORDER BY table_name`,
			[removedFromTables],
		);
		expect(columns.rows).toEqual([]);
	});

	test("enforces one shared handle namespace across inserts, renames, and deletes", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "shared-user", "shared");
		await expect(insertOrganization(pglite, "shared-org", "shared")).rejects.toThrow(
			/handle_registry_pkey|duplicate key/,
		);

		await insertOrganization(pglite, "acme-org", "acme");
		await expect(insertUser(pglite, "acme-user", "acme")).rejects.toThrow(/handle_registry_pkey|duplicate key/);
		await expect(pglite.query(`UPDATE "user" SET "username" = 'acme' WHERE "id" = 'shared-user'`)).rejects.toThrow(
			/handle_registry_pkey|duplicate key/,
		);
		expect(
			(await pglite.query<{ username: string }>(`SELECT "username" FROM "user" WHERE "id" = 'shared-user'`)).rows,
		).toEqual([{ username: "shared" }]);

		await pglite.query(`UPDATE "organization" SET "slug" = 'acme-new' WHERE "id" = 'acme-org'`);
		await insertUser(pglite, "released-user", "acme");
		await pglite.query(`DELETE FROM "user" WHERE "id" = 'shared-user'`);
		await insertOrganization(pglite, "released-org", "shared");
	});

	test("allows exactly one concurrent claimant for a shared handle", async () => {
		await applyBaseline(pglite);
		const claims = await Promise.allSettled([
			insertUser(pglite, "concurrent-user", "contended"),
			insertOrganization(pglite, "concurrent-org", "contended"),
		]);
		expect(claims.filter((claim) => claim.status === "fulfilled")).toHaveLength(1);
		expect(claims.filter((claim) => claim.status === "rejected")).toHaveLength(1);
	});

	test("atomically deletes personal and organization-owned agents with their owner", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "personal-owner", "personal-owner");
		await insertUser(pglite, "personal-agent", "personal-agent", "agent");
		await insertUser(pglite, "org-agent", "org-agent", "agent");
		await insertOrganization(pglite, "owned-org", "owned-org");
		await pglite.query(
			`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_user_id") VALUES ('personal-ownership', 'personal-agent', 'user', 'personal-owner')`,
		);
		await pglite.query(
			`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id") VALUES ('org-ownership', 'org-agent', 'organization', 'owned-org')`,
		);

		await pglite.exec(
			`CREATE TABLE "owner_delete_guard" ("owner_id" text PRIMARY KEY REFERENCES "user"("id") ON DELETE NO ACTION)`,
		);
		await pglite.query(`INSERT INTO "owner_delete_guard" ("owner_id") VALUES ('personal-owner')`);
		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'personal-owner'`)).rejects.toThrow();
		expect(
			(
				await pglite.query<{ id: string }>(
					`SELECT "id" FROM "user" WHERE "id" IN ('personal-owner', 'personal-agent') ORDER BY "id"`,
				)
			).rows,
		).toEqual([{ id: "personal-agent" }, { id: "personal-owner" }]);

		await pglite.exec(`DROP TABLE "owner_delete_guard"`);
		await pglite.query(`DELETE FROM "user" WHERE "id" = 'personal-owner'`);
		expect(
			(await pglite.query(`SELECT 1 FROM "user" WHERE "id" IN ('personal-owner', 'personal-agent')`)).rows,
		).toHaveLength(0);

		await pglite.query(`DELETE FROM "organization" WHERE "id" = 'owned-org'`);
		expect((await pglite.query(`SELECT 1 FROM "user" WHERE "id" = 'org-agent'`)).rows).toHaveLength(0);
	});

	test("enforces ownership scope, foreign keys, and expected indexes", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "owner", "owner");
		await insertUser(pglite, "owned-agent", "owned-agent", "agent");
		await insertOrganization(pglite, "owner-org", "owner-org");

		await expect(
			pglite.query(
				`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_user_id", "owner_org_id") VALUES ('invalid-both', 'owned-agent', 'user', 'owner', 'owner-org')`,
			),
		).rejects.toThrow(/agentOwnership_owner_scope_check|check constraint/);
		await expect(
			pglite.query(
				`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_user_id") VALUES ('missing-agent', 'not-an-agent', 'user', 'owner')`,
			),
		).rejects.toThrow(/agent_ownership_agent_user_id_user_id_fk|foreign key/);

		const indexes = await pglite.query<{ indexname: string }>(
			`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'agent_ownership' ORDER BY indexname`,
		);
		expect(indexes.rows.map((row) => row.indexname)).toEqual(
			expect.arrayContaining([
				"agentOwnership_agentUserId_uidx",
				"agentOwnership_ownerOrgId_idx",
				"agentOwnership_ownerUserId_idx",
			]),
		);
	});

	test("keeps runtime links when their historical approver is deleted", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "runtime-agent", "runtime-agent", "agent");
		await insertUser(pglite, "runtime-approver", "runtime-approver");
		await insertOrganization(pglite, "runtime-org", "runtime-org");
		await pglite.query(
			`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id")
			 VALUES ('runtime-ownership', 'runtime-agent', 'organization', 'runtime-org')`,
		);
		await pglite.query(
			`INSERT INTO "agent_host" ("id", "name", "user_id", "status", "created_at", "updated_at")
			 VALUES ('auth-host', 'Runtime host', 'runtime-approver', 'active', now(), now())`,
		);
		await pglite.query(
			`INSERT INTO "agent" ("id", "name", "user_id", "host_id", "status", "public_key", "created_at", "updated_at")
			 VALUES ('auth-runtime', 'Runtime', NULL, 'auth-host', 'active', '{}', now(), now())`,
		);
		await pglite.query(
			`INSERT INTO "approval_request"
				("id", "method", "agent_id", "host_id", "user_id", "status", "interval", "expires_at", "created_at", "updated_at")
			 VALUES
				('approval-request', 'device_authorization', 'auth-runtime', 'auth-host', 'runtime-approver', 'approved', 5, now() + interval '1 hour', now(), now())`,
		);
		await pglite.query(
			`INSERT INTO "agent_capability_grant"
				("id", "agent_id", "capability", "granted_by", "denied_by", "status", "created_at", "updated_at")
			 VALUES
				('active-grant', 'auth-runtime', 'profile:read', 'runtime-approver', NULL, 'active', now(), now()),
				('denied-grant', 'auth-runtime', 'profile:update', NULL, 'runtime-approver', 'denied', now(), now())`,
		);
		await pglite.query(
			`INSERT INTO "agent_runtime_link"
				("id", "yello_agent_user_id", "auth_agent_id", "auth_host_id", "approval_request_id", "approved_by_user_id", "status")
			 VALUES
				('runtime-link', 'runtime-agent', 'auth-runtime', 'auth-host', 'approval-request', 'runtime-approver', 'active')`,
		);

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'runtime-approver'`);

		expect(
			(
				await pglite.query<{ id: string; approved_by_user_id: string | null }>(
					`SELECT "id", "approved_by_user_id" FROM "agent_runtime_link" WHERE "id" = 'runtime-link'`,
				)
			).rows,
		).toEqual([{ id: "runtime-link", approved_by_user_id: null }]);
		expect(
			(await pglite.query<{ user_id: string | null }>(`SELECT "user_id" FROM "agent_host" WHERE "id" = 'auth-host'`))
				.rows,
		).toEqual([{ user_id: null }]);
		expect((await pglite.query(`SELECT 1 FROM "agent" WHERE "id" = 'auth-runtime'`)).rows).toHaveLength(1);
		expect(
			(await pglite.query<{ user_id: string | null }>(`SELECT "user_id" FROM "agent" WHERE "id" = 'auth-runtime'`))
				.rows,
		).toEqual([{ user_id: null }]);
		expect(
			(
				await pglite.query<{ user_id: string | null }>(
					`SELECT "user_id" FROM "approval_request" WHERE "id" = 'approval-request'`,
				)
			).rows,
		).toEqual([{ user_id: null }]);
		expect(
			(
				await pglite.query<{ denied_by: string | null; granted_by: string | null }>(
					`SELECT "denied_by", "granted_by" FROM "agent_capability_grant" WHERE "agent_id" = 'auth-runtime' ORDER BY "id"`,
				)
			).rows,
		).toEqual([
			{ denied_by: null, granted_by: null },
			{ denied_by: null, granted_by: null },
		]);
		expect((await pglite.query(`SELECT 1 FROM "user" WHERE "id" = 'runtime-agent'`)).rows).toHaveLength(1);
		expect((await pglite.query(`SELECT 1 FROM "organization" WHERE "id" = 'runtime-org'`)).rows).toHaveLength(1);
	});

	test("allows only one live runtime-link intent per Agent Auth runtime", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "runtime-agent", "runtime-agent", "agent");
		await insertUser(pglite, "runtime-approver", "runtime-approver");
		const insertLink = (id: string, status: string) =>
			pglite.query(
				`INSERT INTO "agent_runtime_link"
					("id", "yello_agent_user_id", "auth_agent_id", "auth_host_id", "approval_request_id", "approved_by_user_id", "status")
				 VALUES ($1, 'runtime-agent', 'auth-runtime', 'auth-host', $2, 'runtime-approver', $3)`,
				[id, `approval-${id}`, status],
			);

		await insertLink("pending-link", "pending");
		await expect(insertLink("active-link", "active")).rejects.toThrow(
			/agentRuntimeLink_live_authAgent_uidx|duplicate key/,
		);
		await pglite.query(`UPDATE "agent_runtime_link" SET "status" = 'revoked' WHERE "id" = 'pending-link'`);
		await insertLink("active-link", "active");
	});
});
