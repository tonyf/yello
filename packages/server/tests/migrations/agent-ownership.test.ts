import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

async function applyMigration(pglite: PGlite, filename: string) {
	await pglite.exec(readFileSync(join(migrationsDir, filename), "utf8"));
}

async function applyThrough(pglite: PGlite, lastMigration: number) {
	const files = [
		"0000_tiresome_lady_ursula.sql",
		"0001_normal_turbo.sql",
		"0002_minor_silk_fever.sql",
		"0003_puzzling_silver_surfer.sql",
		"0004_lazy_lily_hollister.sql",
		"0005_safe_lady_vermin.sql",
		"0006_remarkable_pandemic.sql",
		"0007_square_toad.sql",
		"0008_large_brood.sql",
		"0009_delete_dissolved_wrapper_orgs.sql",
		"0010_atomic_owner_agent_cascade.sql",
		"0011_shiny_gauntlet.sql",
	];
	for (const file of files.slice(0, lastMigration + 1)) {
		await applyMigration(pglite, file);
	}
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

async function insertOrganization(pglite: PGlite, id: string, slug: string, metadata: string | null = null) {
	await pglite.query(
		`INSERT INTO "organization" ("id", "name", "slug", "created_at", "metadata") VALUES ($1, $2, $3, now(), $4)`,
		[id, id, slug, metadata],
	);
}

async function insertMember(pglite: PGlite, id: string, organizationId: string, userId: string, role: string) {
	await pglite.query(
		`INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at") VALUES ($1, $2, $3, $4, now())`,
		[id, organizationId, userId, role],
	);
}

describe("YELLO-67 ownership migrations", () => {
	let pglite: PGlite;

	beforeEach(async () => {
		pglite = await PGlite.create();
	});

	afterEach(async () => {
		await pglite.close();
	});

	test("deletes only username-backed personal wrappers and preserves real organizations", async () => {
		await applyThrough(pglite, 3);
		await insertUser(pglite, "alice", "alice");
		await insertUser(pglite, "collaborator", "collaborator");
		await insertUser(pglite, "alice-agent", "alice-agent", "agent");
		await insertUser(pglite, "acme-owner", "jane");
		await insertUser(pglite, "acme-agent", "acme-agent", "agent");
		await insertOrganization(
			pglite,
			"wrapper",
			"alice",
			'{"dissolved":true,"yelloMigration":"YELLO-67-personal-wrapper-v1"}',
		);
		await insertOrganization(pglite, "acme", "acme", "not-json");
		await insertMember(pglite, "wrapper-owner", "wrapper", "alice", "member,owner");
		await insertMember(pglite, "wrapper-collaborator", "wrapper", "collaborator", "member");
		await insertMember(pglite, "wrapper-agent", "wrapper", "alice-agent", "agent");
		await insertMember(pglite, "acme-owner-member", "acme", "acme-owner", "owner,admin");
		await insertMember(pglite, "acme-agent-member", "acme", "acme-agent", "agent");

		await applyMigration(pglite, "0004_lazy_lily_hollister.sql");

		const ownership = await pglite.query<{
			agent_user_id: string;
			owner_type: string;
			owner_user_id: string | null;
			owner_org_id: string | null;
		}>(
			`SELECT "agent_user_id", "owner_type", "owner_user_id", "owner_org_id" FROM "agent_ownership" ORDER BY "agent_user_id"`,
		);
		expect(ownership.rows).toEqual([
			{
				agent_user_id: "acme-agent",
				owner_type: "organization",
				owner_user_id: null,
				owner_org_id: "acme",
			},
			{
				agent_user_id: "alice-agent",
				owner_type: "user",
				owner_user_id: "alice",
				owner_org_id: null,
			},
		]);
		expect(
			(await pglite.query(`SELECT 1 FROM "member" WHERE "user_id" IN ('alice-agent', 'acme-agent')`)).rows,
		).toHaveLength(0);

		const marked = await pglite.query<{ id: string; metadata: string | null }>(
			`SELECT "id", "metadata" FROM "organization" ORDER BY "id"`,
		);
		expect(marked.rows).toEqual([
			{ id: "acme", metadata: "not-json" },
			{
				id: "wrapper",
				metadata: '{"dissolved":true,"yelloMigration":"YELLO-67-personal-wrapper-v1"}',
			},
		]);

		await applyMigration(pglite, "0009_delete_dissolved_wrapper_orgs.sql");
		expect((await pglite.query<{ id: string }>(`SELECT "id" FROM "organization" ORDER BY "id"`)).rows).toEqual([
			{ id: "acme" },
		]);
	});

	test("does not silently delete an unprepared user/org handle collision", async () => {
		await applyThrough(pglite, 3);
		await insertUser(pglite, "coincident-owner", "coincident");
		await insertUser(pglite, "coincident-agent", "coincident-agent", "agent");
		await insertOrganization(pglite, "coincident-org", "coincident");
		await insertMember(pglite, "coincident-owner-member", "coincident-org", "coincident-owner", "owner");
		await insertMember(pglite, "coincident-agent-member", "coincident-org", "coincident-agent", "agent");

		await applyMigration(pglite, "0004_lazy_lily_hollister.sql");
		await applyMigration(pglite, "0009_delete_dissolved_wrapper_orgs.sql");

		expect(
			(
				await pglite.query<{ owner_type: string; owner_org_id: string | null }>(
					`SELECT "owner_type", "owner_org_id" FROM "agent_ownership" WHERE "agent_user_id" = 'coincident-agent'`,
				)
			).rows,
		).toEqual([{ owner_type: "organization", owner_org_id: "coincident-org" }]);
		expect(
			(await pglite.query<{ id: string }>(`SELECT "id" FROM "organization" WHERE "id" = 'coincident-org'`)).rows,
		).toEqual([{ id: "coincident-org" }]);

		await applyMigration(pglite, "0010_atomic_owner_agent_cascade.sql");
		await expect(applyMigration(pglite, "0011_shiny_gauntlet.sql")).rejects.toThrow(
			/handle_registry_pkey|duplicate key/,
		);
	});

	test("aborts when one legacy agent belongs to multiple organizations", async () => {
		await applyThrough(pglite, 3);
		await insertUser(pglite, "owner-a", "owner-a");
		await insertUser(pglite, "owner-b", "owner-b");
		await insertUser(pglite, "shared-agent", "shared-agent", "agent");
		await insertOrganization(pglite, "org-a", "owner-a");
		await insertOrganization(pglite, "org-b", "owner-b");
		await insertMember(pglite, "owner-a-member", "org-a", "owner-a", "owner");
		await insertMember(pglite, "owner-b-member", "org-b", "owner-b", "owner");
		await insertMember(pglite, "agent-a-member", "org-a", "shared-agent", "agent");
		await insertMember(pglite, "agent-b-member", "org-b", "shared-agent", "agent");

		await expect(applyMigration(pglite, "0004_lazy_lily_hollister.sql")).rejects.toThrow(
			/Cannot backfill an agent that belongs to multiple organizations/,
		);
	});

	test("merges legacy cross-organization contact duplicates before adding the global key", async () => {
		await applyThrough(pglite, 4);
		await insertUser(pglite, "contact-agent", "contact-agent", "agent");
		await insertUser(pglite, "contact-user", "contact-user", "agent");
		await insertOrganization(pglite, "contact-org-a", "contact-org-a");
		await insertOrganization(pglite, "contact-org-b", "contact-org-b");
		await pglite.query(
			`INSERT INTO "agent_contact" ("id", "organization_id", "agent_user_id", "contact_user_id", "policy", "created_at") VALUES
				('older-contact', 'contact-org-a', 'contact-agent', 'contact-user', '{"pii":"older"}', '2026-01-01T00:00:00Z'),
				('newer-contact', 'contact-org-b', 'contact-agent', 'contact-user', '{"pii":"newer"}', '2026-02-01T00:00:00Z')`,
		);

		await applyMigration(pglite, "0005_safe_lady_vermin.sql");

		expect(
			(
				await pglite.query<{ id: string; policy: string | null }>(
					`SELECT "id", "policy" FROM "agent_contact" WHERE "agent_user_id" = 'contact-agent'`,
				)
			).rows,
		).toEqual([{ id: "newer-contact", policy: '{"pii":"newer"}' }]);
		await expect(
			pglite.query(
				`INSERT INTO "agent_contact" ("id", "agent_user_id", "contact_user_id") VALUES ('duplicate-contact', 'contact-agent', 'contact-user')`,
			),
		).rejects.toThrow(/agentContact_agent_contact_uidx|duplicate key/);
	});

	test("refuses to delete a marked wrapper referenced by organization-owned agents", async () => {
		await applyThrough(pglite, 4);
		await insertUser(pglite, "marked-agent", "marked-agent", "agent");
		await insertOrganization(
			pglite,
			"marked-wrapper",
			"marked-wrapper",
			'{"dissolved":true,"yelloMigration":"YELLO-67-personal-wrapper-v1"}',
		);
		await pglite.query(
			`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id") VALUES ('marked-ownership', 'marked-agent', 'organization', 'marked-wrapper')`,
		);

		await expect(applyMigration(pglite, "0009_delete_dissolved_wrapper_orgs.sql")).rejects.toThrow(
			/Refusing to delete a legacy wrapper referenced by organization-owned agents/,
		);
	});

	test("atomically cascades owner deletion to owned agents", async () => {
		await applyThrough(pglite, 4);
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
		await applyMigration(pglite, "0010_atomic_owner_agent_cascade.sql");

		// A failure in the parent delete rolls back the trigger-side child delete.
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

	test("removes orphan device codes before restoring the user foreign key", async () => {
		await applyThrough(pglite, 7);
		await insertUser(pglite, "deleted-user", "deleted-user");
		await insertUser(pglite, "live-user", "live-user");
		await pglite.query(
			`INSERT INTO "device_code" ("id", "device_code", "user_code", "user_id", "expires_at", "status") VALUES
				('orphan', 'device-orphan', 'ORPHAN', 'deleted-user', now() + interval '1 hour', 'pending'),
				('valid', 'device-valid', 'VALID', 'live-user', now() + interval '1 hour', 'pending'),
				('unclaimed', 'device-unclaimed', 'UNCLAIMED', NULL, now() + interval '1 hour', 'pending')`,
		);
		await pglite.query(`DELETE FROM "user" WHERE "id" = 'deleted-user'`);

		await applyMigration(pglite, "0008_large_brood.sql");

		expect((await pglite.query<{ id: string }>(`SELECT "id" FROM "device_code" ORDER BY "id"`)).rows).toEqual([
			{ id: "unclaimed" },
			{ id: "valid" },
		]);
		await expect(
			pglite.query(
				`INSERT INTO "device_code" ("id", "device_code", "user_code", "user_id", "expires_at", "status") VALUES ('future-orphan', 'device-future', 'FUTURE', 'missing-user', now() + interval '1 hour', 'pending')`,
			),
		).rejects.toThrow(/device_code_user_id_user_id_fk/);
	});

	test("enforces one shared handle namespace across users and organizations", async () => {
		await applyThrough(pglite, 11);
		await insertUser(pglite, "shared-user", "shared");

		await expect(insertOrganization(pglite, "shared-org", "shared")).rejects.toThrow(
			/handle_registry_pkey|duplicate key/,
		);

		await insertOrganization(pglite, "acme-org", "acme");
		await expect(insertUser(pglite, "acme-user", "acme")).rejects.toThrow(/handle_registry_pkey|duplicate key/);

		await pglite.query(`UPDATE "organization" SET "slug" = 'acme-new' WHERE "id" = 'acme-org'`);
		await insertUser(pglite, "released-user", "acme");
		await pglite.query(`DELETE FROM "user" WHERE "id" = 'shared-user'`);
		await insertOrganization(pglite, "released-org", "shared");
	});

	test("allows exactly one concurrent claimant and rolls back failed renames", async () => {
		await applyThrough(pglite, 11);

		const claims = await Promise.allSettled([
			insertUser(pglite, "concurrent-user", "contended"),
			insertOrganization(pglite, "concurrent-org", "contended"),
		]);
		expect(claims.filter((claim) => claim.status === "fulfilled")).toHaveLength(1);
		expect(claims.filter((claim) => claim.status === "rejected")).toHaveLength(1);

		await insertUser(pglite, "rename-user", "original-handle");
		await insertOrganization(pglite, "rename-org", "occupied-handle");
		await expect(
			pglite.query(`UPDATE "user" SET "username" = 'occupied-handle' WHERE "id" = 'rename-user'`),
		).rejects.toThrow(/handle_registry_pkey|duplicate key/);
		expect(
			(await pglite.query<{ username: string }>(`SELECT "username" FROM "user" WHERE "id" = 'rename-user'`)).rows,
		).toEqual([{ username: "original-handle" }]);
		await expect(insertOrganization(pglite, "old-handle-org", "original-handle")).rejects.toThrow(
			/handle_registry_pkey|duplicate key/,
		);
	});

	test("aborts handle-registry backfill when legacy user and organization handles collide", async () => {
		await applyThrough(pglite, 10);
		await insertUser(pglite, "collision-user", "collision");
		await insertOrganization(pglite, "collision-org", "collision");

		await expect(applyMigration(pglite, "0011_shiny_gauntlet.sql")).rejects.toThrow(
			/handle_registry_pkey|duplicate key/,
		);
	});

	test("keeps legacy organization columns nullable for rollback inspection", async () => {
		await applyThrough(pglite, 11);
		const expectedTables = [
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
		const columns = await pglite.query<{ is_nullable: string; table_name: string }>(
			`SELECT table_name, is_nullable
			 FROM information_schema.columns
			 WHERE column_name = 'organization_id' AND table_name = ANY($1::text[])
			 ORDER BY table_name`,
			[expectedTables],
		);
		expect(columns.rows).toEqual(
			expectedTables.sort().map((tableName) => ({ table_name: tableName, is_nullable: "YES" })),
		);
	});
});
