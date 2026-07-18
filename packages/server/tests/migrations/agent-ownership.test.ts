import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const baselineFilename = "0000_initial.sql";
const contactRequestForwardMigrationFilename = "0001_contact_request_forward_rename.sql";
const contactRelationshipForwardMigrationFilename = "0002_contact_relationship_lifecycle.sql";
const agentDeletionForwardMigrationFilename = "0003_agent_deletion_cleanup.sql";
const parentDeletionForwardMigrationFilename = "0004_first_lenny_balinger.sql";
const internalDescriptionForwardMigrationFilename = "0005_grey_tomas.sql";
const contactTagsForwardMigrationFilename = "0006_windy_joshua_kane.sql";

async function applyBaseline(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, baselineFilename), "utf8"));
}

async function applyContactRequestForwardMigration(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, contactRequestForwardMigrationFilename), "utf8"));
}

async function applyContactRelationshipForwardMigration(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, contactRelationshipForwardMigrationFilename), "utf8"));
}

async function applyAgentDeletionForwardMigration(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, agentDeletionForwardMigrationFilename), "utf8"));
}

async function applyParentDeletionForwardMigration(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, parentDeletionForwardMigrationFilename), "utf8"));
}

async function applyInternalDescriptionForwardMigration(pglite: PGlite) {
	await pglite.exec(readFileSync(join(migrationsDir, internalDescriptionForwardMigrationFilename), "utf8"));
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

async function insertAuthRuntime(
	pglite: PGlite,
	{ authAgentId, authHostId }: { authAgentId: string; authHostId: string },
) {
	await pglite.query(
		`INSERT INTO "agent_host" ("id", "name", "status", "created_at", "updated_at")
		 VALUES ($1, $1, 'active', now(), now())
		 ON CONFLICT ("id") DO NOTHING`,
		[authHostId],
	);
	await pglite.query(
		`INSERT INTO "agent" ("id", "name", "host_id", "status", "public_key", "created_at", "updated_at")
		 VALUES ($1, $1, $2, 'active', '{}', now(), now())
		 ON CONFLICT ("id") DO NOTHING`,
		[authAgentId, authHostId],
	);
}

async function insertRuntimeGraph(
	pglite: PGlite,
	{ yelloAgentUserId, authAgentId, authHostId }: { yelloAgentUserId: string; authAgentId: string; authHostId: string },
) {
	await insertAuthRuntime(pglite, { authAgentId, authHostId });
	await pglite.query(
		`INSERT INTO "approval_request"
			("id", "method", "agent_id", "host_id", "status", "interval", "expires_at", "created_at", "updated_at")
		 VALUES ($1, 'device_authorization', $2, $3, 'approved', 5, now() + interval '1 hour', now(), now())`,
		[`approval-${authAgentId}`, authAgentId, authHostId],
	);
	await pglite.query(
		`INSERT INTO "agent_capability_grant"
			("id", "agent_id", "capability", "status", "created_at", "updated_at")
		 VALUES ($1, $2, 'profile:read', 'active', now(), now())`,
		[`grant-${authAgentId}`, authAgentId],
	);
	await pglite.query(
		`INSERT INTO "agent_runtime_link"
			("id", "yello_agent_user_id", "auth_agent_id", "auth_host_id", "approval_request_id", "status")
		 VALUES ($1, $2, $3, $4, $5, 'active')`,
		[`link-${authAgentId}`, yelloAgentUserId, authAgentId, authHostId, `approval-${authAgentId}`],
	);
}

async function expectRuntimeGraphDeleted(pglite: PGlite, authAgentId: string, authHostId: string) {
	for (const [table, predicate, value] of [
		["agent_runtime_link", "auth_agent_id", authAgentId],
		["agent", "id", authAgentId],
		["agent_capability_grant", "agent_id", authAgentId],
		["approval_request", "agent_id", authAgentId],
		["agent_host", "id", authHostId],
	] as const) {
		expect((await pglite.query(`SELECT 1 FROM "${table}" WHERE "${predicate}" = $1`, [value])).rows).toHaveLength(0);
	}
}

describe("database migrations", () => {
	let pglite: PGlite;

	beforeEach(async () => {
		pglite = await PGlite.create();
	});

	afterEach(async () => {
		await pglite.close();
	});

	test("contains the baseline and forward migrations with matching schema snapshots", () => {
		const sqlFiles = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql"));
		const snapshotFiles = readdirSync(join(migrationsDir, "meta")).filter((file) => file.endsWith("_snapshot.json"));
		const journal = JSON.parse(readFileSync(join(migrationsDir, "meta/_journal.json"), "utf8")) as {
			entries: Array<{ idx: number; tag: string }>;
		};

		expect(sqlFiles).toEqual([
			baselineFilename,
			contactRequestForwardMigrationFilename,
			contactRelationshipForwardMigrationFilename,
			agentDeletionForwardMigrationFilename,
			parentDeletionForwardMigrationFilename,
			internalDescriptionForwardMigrationFilename,
			contactTagsForwardMigrationFilename,
		]);
		expect(snapshotFiles).toEqual([
			"0000_snapshot.json",
			"0001_snapshot.json",
			"0002_snapshot.json",
			"0003_snapshot.json",
			"0004_snapshot.json",
			"0005_snapshot.json",
			"0006_snapshot.json",
		]);
		expect(journal.entries).toEqual([
			{ idx: 0, version: "7", when: expect.any(Number), tag: "0000_initial", breakpoints: true },
			{
				idx: 1,
				version: "7",
				when: expect.any(Number),
				tag: "0001_contact_request_forward_rename",
				breakpoints: true,
			},
			{
				idx: 2,
				version: "7",
				when: expect.any(Number),
				tag: "0002_contact_relationship_lifecycle",
				breakpoints: true,
			},
			{
				idx: 3,
				version: "7",
				when: expect.any(Number),
				tag: "0003_agent_deletion_cleanup",
				breakpoints: true,
			},
			{
				idx: 4,
				version: "7",
				when: expect.any(Number),
				tag: "0004_first_lenny_balinger",
				breakpoints: true,
			},
			{
				idx: 5,
				version: "7",
				when: expect.any(Number),
				tag: "0005_grey_tomas",
				breakpoints: true,
			},
			{
				idx: 6,
				version: "7",
				when: expect.any(Number),
				tag: "0006_windy_joshua_kane",
				breakpoints: true,
			},
		]);
	});

	test("renames the legacy friend-request schema and preserves existing request data", async () => {
		await pglite.exec(`
			CREATE TABLE "user" ("id" text PRIMARY KEY);
			CREATE TABLE "chat_send_intent" ("id" text PRIMARY KEY);
			CREATE TABLE "friend_request" (
				"id" text PRIMARY KEY,
				"from_agent_user_id" text NOT NULL,
				"to_agent_user_id" text NOT NULL,
				"reason" text,
				"permissions" text,
				"status" text DEFAULT 'pending' NOT NULL,
				"created_by_user_id" text,
				"send_approved_by_user_id" text,
				"created_at" timestamp DEFAULT now() NOT NULL,
				"send_approved_at" timestamp,
				"denied_at" timestamp,
				"responded_at" timestamp,
				CONSTRAINT "friend_request_from_agent_user_id_user_id_fk" FOREIGN KEY ("from_agent_user_id") REFERENCES "user"("id") ON DELETE cascade,
				CONSTRAINT "friend_request_to_agent_user_id_user_id_fk" FOREIGN KEY ("to_agent_user_id") REFERENCES "user"("id") ON DELETE cascade,
				CONSTRAINT "friend_request_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE set null,
				CONSTRAINT "friend_request_send_approved_by_user_id_user_id_fk" FOREIGN KEY ("send_approved_by_user_id") REFERENCES "user"("id") ON DELETE set null
			);
			CREATE INDEX "friendRequest_fromAgentUserId_idx" ON "friend_request" ("from_agent_user_id");
			CREATE INDEX "friendRequest_toAgentUserId_idx" ON "friend_request" ("to_agent_user_id");
			CREATE INDEX "friendRequest_status_idx" ON "friend_request" ("status");
			CREATE INDEX "friendRequest_createdByUserId_idx" ON "friend_request" ("created_by_user_id");
			CREATE UNIQUE INDEX "friendRequest_active_pair_uidx" ON "friend_request" (
				least("from_agent_user_id", "to_agent_user_id"),
				greatest("from_agent_user_id", "to_agent_user_id")
			) WHERE "status" IN ('pending_approval', 'pending');
			INSERT INTO "user" ("id") VALUES ('source-agent'), ('target-agent'), ('owner');
			INSERT INTO "friend_request" (
				"id", "from_agent_user_id", "to_agent_user_id", "reason", "status", "created_by_user_id"
			) VALUES ('existing-request', 'source-agent', 'target-agent', 'hello', 'pending', 'owner');
		`);

		await applyContactRequestForwardMigration(pglite);
		await applyContactRelationshipForwardMigration(pglite);

		expect((await pglite.query(`SELECT to_regclass('public.friend_request') AS name`)).rows).toEqual([
			{ name: null },
		]);
		expect(
			(
				await pglite.query(
					`SELECT "id", "source_agent_user_id", "target_agent_user_id", "reason", "status", "created_by_user_id"
					 FROM "contact_request"`,
				)
			).rows,
		).toEqual([
			{
				id: "existing-request",
				source_agent_user_id: "source-agent",
				target_agent_user_id: "target-agent",
				reason: "hello",
				status: "pending",
				created_by_user_id: "owner",
			},
		]);
		const relationNames = (
			await pglite.query<{ name: string }>(
				`SELECT conname AS name FROM pg_constraint WHERE conrelid = 'contact_request'::regclass
				 UNION
				 SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'contact_request'`,
			)
		).rows.map((row) => row.name);
		expect(relationNames).toEqual(
			expect.arrayContaining([
				"contact_request_pkey",
				"contact_request_source_agent_user_id_user_id_fk",
				"contact_request_target_agent_user_id_user_id_fk",
				"contactRequest_sourceAgentUserId_idx",
				"contactRequest_targetAgentUserId_idx",
				"contactRequest_active_pair_uidx",
			]),
		);
		expect(
			(
				await pglite.query<{ table_name: string }>(
					`SELECT table_name FROM information_schema.tables
					 WHERE table_schema = 'public' AND table_name LIKE 'contact_relationship%'
					 ORDER BY table_name`,
				)
			).rows,
		).toEqual([{ table_name: "contact_relationship" }, { table_name: "contact_relationship_mutation" }]);
		expect(
			(
				await pglite.query<{ column_name: string }>(
					`SELECT column_name FROM information_schema.columns
					 WHERE table_schema = 'public' AND table_name = 'contact_request'
					   AND column_name IN ('removed_at', 'removed_by_user_id')
					 ORDER BY column_name`,
				)
			).rows,
		).toEqual([{ column_name: "removed_at" }, { column_name: "removed_by_user_id" }]);
		expect(
			(
				await pglite.query<{ column_name: string; is_nullable: string }>(
					`SELECT column_name, is_nullable FROM information_schema.columns
					 WHERE table_schema = 'public' AND table_name IN ('chat_send_intent', 'chat_permission_request')
					   AND column_name = 'relationship_generation'`,
				)
			).rows,
		).toEqual([{ column_name: "relationship_generation", is_nullable: "YES" }]);
		await expect(
			pglite.query(
				`INSERT INTO "chat_send_intent" ("id", "relationship_generation")
				 VALUES ('legacy-null-generation', null), ('legacy-positive-generation', 1)`,
			),
		).resolves.toBeDefined();
		await expect(
			pglite.query(
				`INSERT INTO "chat_send_intent" ("id", "relationship_generation") VALUES ('legacy-zero-generation', 0)`,
			),
		).rejects.toThrow(/chatSendIntent_relationship_generation_check|check constraint/);
	});

	test("keeps the final baseline intact when every forward migration runs on a fresh database", async () => {
		await applyBaseline(pglite);
		await expect(applyContactRequestForwardMigration(pglite)).resolves.toBeUndefined();
		await expect(applyContactRelationshipForwardMigration(pglite)).resolves.toBeUndefined();
		await expect(applyAgentDeletionForwardMigration(pglite)).resolves.toBeUndefined();
		await expect(applyParentDeletionForwardMigration(pglite)).resolves.toBeUndefined();
		await expect(applyInternalDescriptionForwardMigration(pglite)).resolves.toBeUndefined();
		expect(
			(
				await pglite.query(
					`SELECT column_name FROM information_schema.columns
					 WHERE table_schema = 'public' AND table_name = 'user'
					   AND column_name = 'agent_internal_description'`,
				)
			).rows,
		).toEqual([{ column_name: "agent_internal_description" }]);
		await insertUser(pglite, "fresh-source", "fresh-source", "agent");
		await insertUser(pglite, "fresh-target", "fresh-target", "agent");
		await expect(
			pglite.query(
				`INSERT INTO "contact_request" ("id", "source_agent_user_id", "target_agent_user_id")
				 VALUES ('fresh-request', 'fresh-source', 'fresh-target')`,
			),
		).resolves.toBeDefined();
		const triggerNames = (
			await pglite.query<{ trigger_name: string }>(
				`SELECT DISTINCT trigger_name FROM information_schema.triggers
				 WHERE trigger_name IN (
					'yello_require_managed_agent_role',
					'yello_require_agent_role_for_ownership',
					'yello_preserve_agent_org_manager',
					'yello_preserve_agent_org_manager_role',
					'yello_preserve_agent_org_manager_user',
					'yello_10_agent_runtime_graph_delete',
					'yello_external_sync_chat_delete'
				 )
				 ORDER BY trigger_name`,
			)
		).rows.map((row) => row.trigger_name);
		expect(triggerNames).toEqual([
			"yello_10_agent_runtime_graph_delete",
			"yello_external_sync_chat_delete",
			"yello_preserve_agent_org_manager",
			"yello_preserve_agent_org_manager_role",
			"yello_preserve_agent_org_manager_user",
			"yello_require_agent_role_for_ownership",
			"yello_require_managed_agent_role",
		]);
		const [kindConstraint] = (
			await pglite.query<{ definition: string }>(
				`SELECT pg_get_constraintdef(oid) AS definition
				 FROM pg_constraint WHERE conname = 'externalSyncJob_kind_check'`,
			)
		).rows;
		expect(kindConstraint?.definition).toContain("s2_chat_stream_delete");
	});

	test("backfills legacy prepared contact sends with the active relationship generation", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "legacy-author", "legacy-author", "agent");
		await insertUser(pglite, "legacy-recipient", "legacy-recipient", "agent");
		await insertUser(pglite, "internal-recipient", "internal-recipient", "agent");
		await insertUser(pglite, "internal-owner", "internal-owner");
		await pglite.exec(`
			INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_user_id") VALUES
				('ownership-legacy-author', 'legacy-author', 'user', 'internal-owner'),
				('ownership-internal-recipient', 'internal-recipient', 'user', 'internal-owner');
			INSERT INTO "agent_contact" ("id", "agent_user_id", "contact_user_id") VALUES
				('edge-a-b', 'legacy-author', 'legacy-recipient'),
				('edge-b-a', 'legacy-recipient', 'legacy-author'),
				('edge-a-internal', 'legacy-author', 'internal-recipient'),
				('edge-internal-a', 'internal-recipient', 'legacy-author');
			INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES
				('legacy-contact-chat', 'legacy-author', 'legacy-recipient'),
				('legacy-internal-chat', 'internal-recipient', 'legacy-author');
			INSERT INTO "chat_send_intent" (
				"id", "chat_id", "author_user_id", "recipient_user_id", "client_message_id",
				"original_content_hash", "message_payload", "expected_s2_seq_num"
			) VALUES
				('legacy-contact-intent', 'legacy-contact-chat', 'legacy-author', 'legacy-recipient', 'contact-message', 'hash', '{}', 0),
				('legacy-internal-intent', 'legacy-internal-chat', 'legacy-author', 'internal-recipient', 'internal-message', 'hash', '{}', 0);
		`);

		await applyContactRelationshipForwardMigration(pglite);

		expect(
			(
				await pglite.query(
					`SELECT "id", "relationship_generation" FROM "chat_send_intent"
					 WHERE "id" LIKE 'legacy-%-intent' ORDER BY "id"`,
				)
			).rows,
		).toEqual([
			{ id: "legacy-contact-intent", relationship_generation: 1 },
			{ id: "legacy-internal-intent", relationship_generation: null },
		]);
	});

	test("backfills one active relationship for each reciprocal legacy contact pair", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "legacy-agent-a", "legacy-agent-a", "agent");
		await insertUser(pglite, "legacy-agent-b", "legacy-agent-b", "agent");
		await insertUser(pglite, "legacy-agent-c", "legacy-agent-c", "agent");
		await pglite.query(
			`INSERT INTO "agent_contact" ("id", "agent_user_id", "contact_user_id", "created_at") VALUES
			 ('legacy-a-b', 'legacy-agent-a', 'legacy-agent-b', '2025-01-02T00:00:00Z'),
			 ('legacy-b-a', 'legacy-agent-b', 'legacy-agent-a', '2025-01-01T00:00:00Z'),
			 ('legacy-a-c', 'legacy-agent-a', 'legacy-agent-c', '2025-01-03T00:00:00Z')`,
		);

		await expect(applyContactRelationshipForwardMigration(pglite)).resolves.toBeUndefined();
		await expect(applyContactRelationshipForwardMigration(pglite)).resolves.toBeUndefined();

		expect(
			(
				await pglite.query<{
					id: string;
					user_a_id: string;
					user_b_id: string;
					generation: number;
					status: string;
					created_at_is_earliest: boolean;
				}>(
					`SELECT "id", "user_a_id", "user_b_id", "generation", "status",
					        "created_at" = timestamp '2025-01-01 00:00:00' AS "created_at_is_earliest"
					 FROM "contact_relationship" ORDER BY "user_a_id", "user_b_id"`,
				)
			).rows,
		).toEqual([
			{
				id: "legacy-contact:14:legacy-agent-a:legacy-agent-b",
				user_a_id: "legacy-agent-a",
				user_b_id: "legacy-agent-b",
				generation: 1,
				status: "active",
				created_at_is_earliest: true,
			},
		]);
	});

	test("enforces recoverable webhook claim state in the fresh baseline", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "webhook-sender", "webhook-sender", "agent");
		await insertUser(pglite, "webhook-recipient", "webhook-recipient", "agent");
		await pglite.query(
			`INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES ('webhook-chat', 'webhook-sender', 'webhook-recipient')`,
		);
		await pglite.query(
			`INSERT INTO "agent_webhook_endpoint" ("id", "yello_agent_user_id", "url", "signing_secret")
			 VALUES ('webhook-endpoint', 'webhook-recipient', 'https://example.test/hook', 'secret')`,
		);
		const insertAttempt = (id: string, status: string, claimToken: string | null, claimExpiresAt: Date | null) =>
			pglite.query(
				`INSERT INTO "agent_webhook_delivery_attempt"
				 ("id", "endpoint_id", "chat_id", "message_id", "target_agent_user_id", "payload", "status", "claim_token", "claim_expires_at")
				 VALUES ($1, 'webhook-endpoint', 'webhook-chat', $1 || '-message', 'webhook-recipient', '{}', $2, $3, $4)`,
				[id, status, claimToken, claimExpiresAt],
			);

		await expect(insertAttempt("unclaimed", "pending", null, null)).resolves.toBeDefined();
		await expect(insertAttempt("claimed", "failed", "claim-1", new Date(Date.now() + 60_000))).resolves.toBeDefined();
		for (const [id, status, token, expires] of [
			["token-only", "pending", "claim-2", null],
			["expiry-only", "pending", null, new Date()],
			["delivered-claim", "delivered", "claim-3", new Date()],
			["dead-letter-claim", "dead_letter", "claim-4", new Date()],
		] as const) {
			await expect(insertAttempt(id, status, token, expires)).rejects.toThrow(
				/agentWebhookDelivery_claim_check|check constraint/,
			);
		}
	});

	test("enforces one sorted chat and one active contact request per unordered pair", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "pair-agent-a", "pair-agent-a", "agent");
		await insertUser(pglite, "pair-agent-b", "pair-agent-b", "agent");

		await expect(
			pglite.query(
				`INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES ('chat-pair', 'pair-agent-a', 'pair-agent-b')`,
			),
		).resolves.toBeDefined();
		await expect(
			pglite.query(
				`INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES ('chat-pair-duplicate', 'pair-agent-a', 'pair-agent-b')`,
			),
		).rejects.toThrow(/chat_user_pair_uidx|unique/);
		await expect(
			pglite.query(
				`INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES ('chat-reversed', 'pair-agent-b', 'pair-agent-a')`,
			),
		).rejects.toThrow(/chat_user_pair_uidx|unique/);

		const insertRequest = (id: string, from: string, to: string, status = "pending") =>
			pglite.query(
				`INSERT INTO "contact_request" ("id", "source_agent_user_id", "target_agent_user_id", "status") VALUES ($1, $2, $3, $4)`,
				[id, from, to, status],
			);
		const contenders = await Promise.allSettled([
			insertRequest("request-a", "pair-agent-a", "pair-agent-b"),
			insertRequest("request-b", "pair-agent-b", "pair-agent-a", "pending_approval"),
		]);
		expect(contenders.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(contenders.filter((result) => result.status === "rejected")).toHaveLength(1);

		await pglite.query(`UPDATE "contact_request" SET "status" = 'accepted'`);
		await expect(insertRequest("request-after-accept", "pair-agent-b", "pair-agent-a")).resolves.toBeDefined();
		await pglite.query(`UPDATE "contact_request" SET "status" = 'rejected' WHERE "id" = 'request-after-accept'`);
		await expect(insertRequest("request-after-reject", "pair-agent-a", "pair-agent-b")).resolves.toBeDefined();
	});

	test("enforces recoverable chat-send states and webhook enqueue uniqueness", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "send-author", "send-author", "agent");
		await insertUser(pglite, "send-recipient", "send-recipient", "agent");
		await pglite.query(
			`INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES ('send-chat', 'send-author', 'send-recipient')`,
		);
		const base = `("id", "chat_id", "author_user_id", "recipient_user_id", "client_message_id", "original_content_hash", "message_payload", "expected_s2_seq_num"`;
		await expect(
			pglite.query(
				`INSERT INTO "chat_send_intent" ${base}) VALUES ('prepared', 'send-chat', 'send-author', 'send-recipient', 'prepared', 'hash', '{}', 0)`,
			),
		).resolves.toBeDefined();
		await expect(
			pglite.query(
				`INSERT INTO "chat_send_intent" ${base}, "status", "append_start_seq_num", "append_start_timestamp", "append_end_seq_num", "append_end_timestamp", "append_tail_seq_num", "append_tail_timestamp")
				 VALUES ('appended', 'send-chat', 'send-author', 'send-recipient', 'appended', 'hash', '{}', 1, 'appended', 1, now(), 2, now(), 2, now())`,
			),
		).resolves.toBeDefined();
		await expect(
			pglite.query(
				`INSERT INTO "chat_send_intent" ${base}, "status", "append_start_seq_num", "append_start_timestamp", "append_end_seq_num", "append_end_timestamp", "append_tail_seq_num", "append_tail_timestamp", "webhook_enqueued_count", "completed_at")
				 VALUES ('completed', 'send-chat', 'send-author', 'send-recipient', 'completed', 'hash', '{}', 2, 'completed', 2, now(), 3, now(), 3, now(), 1, now())`,
			),
		).resolves.toBeDefined();

		for (const sql of [
			`INSERT INTO "chat_send_intent" ${base}, "status") VALUES ('bad-status', 'send-chat', 'send-author', 'send-recipient', 'bad-status', 'hash', '{}', 3, 'unknown')`,
			`INSERT INTO "chat_send_intent" ${base}, "status") VALUES ('missing-append', 'send-chat', 'send-author', 'send-recipient', 'missing-append', 'hash', '{}', 4, 'appended')`,
			`INSERT INTO "chat_send_intent" ${base}, "status", "append_start_seq_num", "append_start_timestamp", "append_end_seq_num", "append_end_timestamp", "append_tail_seq_num", "append_tail_timestamp") VALUES ('missing-completion', 'send-chat', 'send-author', 'send-recipient', 'missing-completion', 'hash', '{}', 5, 'completed', 5, now(), 6, now(), 6, now())`,
		]) {
			await expect(pglite.query(sql)).rejects.toThrow(/chatSendIntent_.*_check|check constraint/);
		}

		await pglite.query(
			`INSERT INTO "agent_webhook_endpoint" ("id", "yello_agent_user_id", "url", "signing_secret") VALUES ('send-endpoint', 'send-recipient', 'https://example.test/hook', 'secret')`,
		);
		const insertDelivery = (id: string) =>
			pglite.query(
				`INSERT INTO "agent_webhook_delivery_attempt" ("id", "endpoint_id", "chat_id", "message_id", "target_agent_user_id", "payload") VALUES ($1, 'send-endpoint', 'send-chat', 'completed', 'send-recipient', '{}')`,
				[id],
			);
		await expect(insertDelivery("delivery-1")).resolves.toBeDefined();
		await expect(insertDelivery("delivery-2")).rejects.toThrow(
			/agentWebhookDelivery_endpoint_chat_message_uidx|unique/,
		);
	});

	test("boots the complete final schema without upgrade or backfill SQL", async () => {
		const sql = readFileSync(join(migrationsDir, baselineFilename), "utf8");
		expect(sql).not.toContain("YELLO_67");
		expect(sql).not.toContain("LOCK TABLE");
		expect(sql).not.toMatch(/INSERT INTO "handle_registry"[^;]*\bSELECT\b/);
		// PGlite is single-user/single-connection, so it cannot reproduce the
		// multi-session row-lock interleaving. Keep the sequential last-reference
		// regression below and assert the lock protocol structurally here.
		const linkLock = sql.indexOf('FROM "agent_runtime_link" arl\n\tWHERE arl."yello_agent_user_id" = OLD."id"');
		const agentLock = sql.indexOf('FROM "agent" a\n\tWHERE a."id" = ANY(candidate_auth_agent_ids)');
		const hostLock = sql.indexOf('FROM "agent_host" ah\n\tWHERE ah."id" = ANY(candidate_auth_host_ids)');
		const agentDelete = sql.indexOf('DELETE FROM "agent" a');
		const organizationManagerLock = sql.indexOf(
			'FROM "organization" o\n\tWHERE o."id" = OLD."organization_id"\n\tFOR UPDATE',
		);
		const replacementManagerCheck = sql.indexOf('FROM "member" replacement', organizationManagerLock);
		expect(linkLock).toBeGreaterThan(-1);
		expect(agentLock).toBeGreaterThan(linkLock);
		expect(hostLock).toBeGreaterThan(agentLock);
		expect(agentDelete).toBeGreaterThan(hostLock);
		expect(sql.slice(linkLock, agentLock)).toContain('ORDER BY arl."id"\n\tFOR UPDATE');
		expect(sql.slice(agentLock, hostLock)).toContain('ORDER BY a."id"\n\tFOR UPDATE');
		expect(sql.slice(hostLock, agentDelete)).toContain('ORDER BY ah."id"\n\tFOR UPDATE');
		expect(organizationManagerLock).toBeGreaterThan(-1);
		expect(replacementManagerCheck).toBeGreaterThan(organizationManagerLock);

		await applyBaseline(pglite);

		const tables = await pglite.query<{ table_name: string }>(
			`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
		);
		expect(tables.rows.map((row) => row.table_name)).toEqual(
			expect.arrayContaining([
				"agent_ownership",
				"agent_visibility_grant",
				"contact_relationship",
				"contact_relationship_mutation",
				"handle_registry",
				"team",
				"user",
			]),
		);
		const reservationColumns = await pglite.query<{ column_name: string; is_nullable: string }>(
			`SELECT column_name, is_nullable
			 FROM information_schema.columns
			 WHERE table_name = 'contact_relationship_mutation'
			 ORDER BY column_name`,
		);
		expect(reservationColumns.rows).toEqual(
			expect.arrayContaining(
				[
					"generation",
					"operation",
					"operation_ref",
					"process_boot_id",
					"process_id",
					"process_started_at",
					"relationship_id",
					"server_instance_id",
				].map((column_name) => ({ column_name, is_nullable: "NO" })),
			),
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
			"contact_request",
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

	test("blocks new owned agents while durable parent deletion is draining", async () => {
		await applyBaseline(pglite);
		await insertOrganization(pglite, "deleting-org", "deleting-org");
		await insertUser(pglite, "late-agent", "late-agent", "agent");
		await pglite.query(
			`INSERT INTO "parent_agent_deletion" ("id", "owner_type", "owner_id")
			 VALUES ('organization:deleting-org', 'organization', 'deleting-org')`,
		);

		await expect(
			pglite.query(
				`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id")
				 VALUES ('late-ownership', 'late-agent', 'organization', 'deleting-org')`,
			),
		).rejects.toThrow(/parent deletion is already draining/);

		await pglite.query(`DELETE FROM "parent_agent_deletion" WHERE "id" = 'organization:deleting-org'`);
		await expect(
			pglite.query(
				`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id")
				 VALUES ('late-ownership', 'late-agent', 'organization', 'deleting-org')`,
			),
		).resolves.toBeDefined();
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
		await insertRuntimeGraph(pglite, {
			yelloAgentUserId: "personal-agent",
			authAgentId: "personal-auth-agent",
			authHostId: "personal-auth-host",
		});
		await insertRuntimeGraph(pglite, {
			yelloAgentUserId: "org-agent",
			authAgentId: "org-auth-agent",
			authHostId: "org-auth-host",
		});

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
		expect((await pglite.query(`SELECT 1 FROM "agent" WHERE "id" = 'personal-auth-agent'`)).rows).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_capability_grant" WHERE "agent_id" = 'personal-auth-agent'`)).rows,
		).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "approval_request" WHERE "agent_id" = 'personal-auth-agent'`)).rows,
		).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_runtime_link" WHERE "auth_agent_id" = 'personal-auth-agent'`)).rows,
		).toHaveLength(1);
		expect((await pglite.query(`SELECT 1 FROM "agent_host" WHERE "id" = 'personal-auth-host'`)).rows).toHaveLength(1);

		await pglite.exec(`DROP TABLE "owner_delete_guard"`);
		await pglite.query(`DELETE FROM "user" WHERE "id" = 'personal-owner'`);
		expect(
			(await pglite.query(`SELECT 1 FROM "user" WHERE "id" IN ('personal-owner', 'personal-agent')`)).rows,
		).toHaveLength(0);
		await expectRuntimeGraphDeleted(pglite, "personal-auth-agent", "personal-auth-host");

		await pglite.query(`DELETE FROM "organization" WHERE "id" = 'owned-org'`);
		expect((await pglite.query(`SELECT 1 FROM "user" WHERE "id" = 'org-agent'`)).rows).toHaveLength(0);
		await expectRuntimeGraphDeleted(pglite, "org-auth-agent", "org-auth-host");
	});

	test("preserves a live manager for agent-owning organizations without blocking safe deletions", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "managed-org-owner", "managed-org-owner");
		await insertUser(pglite, "managed-org-admin", "managed-org-admin");
		await insertUser(pglite, "managed-org-agent", "managed-org-agent", "agent");
		await insertOrganization(pglite, "managed-org", "managed-org");
		await pglite.exec(`
			INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at")
			VALUES ('managed-owner-member', 'managed-org', 'managed-org-owner', ' owner ', now());
			INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id")
			VALUES ('managed-org-ownership', 'managed-org-agent', 'organization', 'managed-org');
		`);

		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-owner'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await expect(pglite.query(`UPDATE "user" SET "role" = 'agent' WHERE "id" = 'managed-org-owner'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await expect(
			pglite.query(`UPDATE "user" SET "role" = 'agent,user' WHERE "id" = 'managed-org-owner'`),
		).rejects.toThrow(/agent-owning organization must retain a live human owner or admin|check constraint/);
		await expect(pglite.query(`UPDATE "user" SET "banned" = true WHERE "id" = 'managed-org-owner'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await expect(
			pglite.query(`UPDATE "member" SET "role" = 'member' WHERE "id" = 'managed-owner-member'`),
		).rejects.toThrow(/agent-owning organization must retain a live human owner or admin|check constraint/);
		expect((await pglite.query(`SELECT 1 FROM "user" WHERE "id" = 'managed-org-owner'`)).rows).toHaveLength(1);

		await pglite.query(
			`INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at")
			 VALUES ('managed-admin-member', 'managed-org', 'managed-org-admin', 'admin', now())`,
		);
		await pglite.query(`UPDATE "user" SET "role" = 'agent,user' WHERE "id" = 'managed-org-admin'`);
		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-owner'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await pglite.query(`UPDATE "user" SET "role" = NULL WHERE "id" = 'managed-org-admin'`);
		await pglite.query(`UPDATE "user" SET "banned" = true WHERE "id" = 'managed-org-admin'`);
		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-owner'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await pglite.query(`UPDATE "user" SET "banned" = false WHERE "id" = 'managed-org-admin'`);
		await expect(
			pglite.query(`UPDATE "user" SET "role" = 'agent,user' WHERE "id" = 'managed-org-owner'`),
		).resolves.toBeDefined();
		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-owner'`)).resolves.toBeDefined();
		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-admin'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await expect(pglite.query(`UPDATE "user" SET "role" = 'agent' WHERE "id" = 'managed-org-admin'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await expect(pglite.query(`UPDATE "user" SET "banned" = true WHERE "id" = 'managed-org-admin'`)).rejects.toThrow(
			/agent-owning organization must retain a live human owner or admin|check constraint/,
		);
		await expect(
			pglite.query(`UPDATE "member" SET "role" = 'member' WHERE "id" = 'managed-admin-member'`),
		).rejects.toThrow(/agent-owning organization must retain a live human owner or admin|check constraint/);

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-agent'`);
		await expect(pglite.query(`DELETE FROM "user" WHERE "id" = 'managed-org-admin'`)).resolves.toBeDefined();

		await insertUser(pglite, "deleted-org-owner", "deleted-org-owner");
		await insertUser(pglite, "deleted-org-agent", "deleted-org-agent", "agent");
		await insertOrganization(pglite, "deleted-org", "deleted-org");
		await pglite.exec(`
			INSERT INTO "member" ("id", "organization_id", "user_id", "role", "created_at")
			VALUES ('deleted-org-member', 'deleted-org', 'deleted-org-owner', 'owner', now());
			INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id")
			VALUES ('deleted-org-ownership', 'deleted-org-agent', 'organization', 'deleted-org');
		`);
		await expect(pglite.query(`DELETE FROM "organization" WHERE "id" = 'deleted-org'`)).resolves.toBeDefined();
		expect((await pglite.query(`SELECT 1 FROM "user" WHERE "id" = 'deleted-org-agent'`)).rows).toHaveLength(0);
	});

	test("rejects managed-agent role drift and still cleans direct, personal-owner, and org-owner deletion after simulated legacy drift", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "drift-direct-owner", "drift-direct-owner");
		await insertUser(pglite, "drift-personal-owner", "drift-personal-owner");
		await insertUser(pglite, "drift-direct-agent", "drift-direct-agent", "agent");
		await insertUser(pglite, "drift-personal-agent", "drift-personal-agent", "agent");
		await insertUser(pglite, "drift-org-agent", "drift-org-agent", "agent");
		await insertUser(pglite, "drift-peer", "drift-peer");
		await insertOrganization(pglite, "drift-org", "drift-org");
		await pglite.exec(`
			INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_user_id") VALUES
				('drift-direct-ownership', 'drift-direct-agent', 'user', 'drift-direct-owner'),
				('drift-personal-ownership', 'drift-personal-agent', 'user', 'drift-personal-owner');
			INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_org_id") VALUES
				('drift-org-ownership', 'drift-org-agent', 'organization', 'drift-org');
			INSERT INTO "chat" ("id", "user_a_id", "user_b_id") VALUES
				('drift-direct-chat', 'drift-direct-agent', 'drift-peer'),
				('drift-personal-chat', 'drift-personal-agent', 'drift-peer'),
				('drift-org-chat', 'drift-org-agent', 'drift-peer');
		`);
		for (const [agentId, authAgentId, authHostId] of [
			["drift-direct-agent", "drift-direct-auth", "drift-direct-host"],
			["drift-personal-agent", "drift-personal-auth", "drift-personal-host"],
			["drift-org-agent", "drift-org-auth", "drift-org-host"],
		] as const) {
			await insertRuntimeGraph(pglite, { yelloAgentUserId: agentId, authAgentId, authHostId });
		}
		await pglite.query(`DELETE FROM "external_sync_job"`);

		await expect(pglite.query(`UPDATE "user" SET "role" = 'user' WHERE "id" = 'drift-direct-agent'`)).rejects.toThrow(
			/managed agent role must remain agent|check constraint/,
		);
		expect(
			(await pglite.query<{ role: string }>(`SELECT "role" FROM "user" WHERE "id" = 'drift-direct-agent'`)).rows,
		).toEqual([{ role: "agent" }]);

		// Simulate a pre-invariant/corrupt database without weakening the installed
		// baseline: deletion must classify agents from ownership/runtime state.
		await pglite.exec(`DROP TRIGGER "yello_require_managed_agent_role" ON "user"`);
		await pglite.query(
			`UPDATE "user" SET "role" = 'user' WHERE "id" IN ('drift-direct-agent', 'drift-personal-agent', 'drift-org-agent')`,
		);

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'drift-direct-agent'`);
		await pglite.query(`DELETE FROM "user" WHERE "id" = 'drift-personal-owner'`);
		await pglite.query(`DELETE FROM "organization" WHERE "id" = 'drift-org'`);

		expect(
			(
				await pglite.query<{ id: string }>(
					`SELECT "id" FROM "user" WHERE "id" IN ('drift-direct-agent', 'drift-personal-agent', 'drift-org-agent')`,
				)
			).rows,
		).toEqual([]);
		await expectRuntimeGraphDeleted(pglite, "drift-direct-auth", "drift-direct-host");
		await expectRuntimeGraphDeleted(pglite, "drift-personal-auth", "drift-personal-host");
		await expectRuntimeGraphDeleted(pglite, "drift-org-auth", "drift-org-host");
		expect(
			(
				await pglite.query<{ subject_id: string }>(
					`SELECT "subject_id" FROM "external_sync_job"
					 WHERE "kind" = 's2_chat_stream_delete' ORDER BY "subject_id"`,
				)
			).rows,
		).toEqual([
			{ subject_id: "drift-direct-chat" },
			{ subject_id: "drift-org-chat" },
			{ subject_id: "drift-personal-chat" },
		]);
	});

	test("preserves a shared host after the first distinct-agent deletion and removes it after the final deletion", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "deleted-agent", "deleted-agent", "agent");
		await insertUser(pglite, "surviving-agent", "surviving-agent", "agent");
		await insertRuntimeGraph(pglite, {
			yelloAgentUserId: "deleted-agent",
			authAgentId: "deleted-auth-agent",
			authHostId: "shared-auth-host",
		});
		await insertRuntimeGraph(pglite, {
			yelloAgentUserId: "surviving-agent",
			authAgentId: "surviving-auth-agent",
			authHostId: "shared-auth-host",
		});

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'deleted-agent'`);

		expect((await pglite.query(`SELECT 1 FROM "agent" WHERE "id" = 'deleted-auth-agent'`)).rows).toHaveLength(0);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_capability_grant" WHERE "agent_id" = 'deleted-auth-agent'`)).rows,
		).toHaveLength(0);
		expect(
			(await pglite.query(`SELECT 1 FROM "approval_request" WHERE "agent_id" = 'deleted-auth-agent'`)).rows,
		).toHaveLength(0);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_runtime_link" WHERE "auth_agent_id" = 'deleted-auth-agent'`)).rows,
		).toHaveLength(0);
		expect((await pglite.query(`SELECT 1 FROM "agent_host" WHERE "id" = 'shared-auth-host'`)).rows).toHaveLength(1);
		expect((await pglite.query(`SELECT 1 FROM "agent" WHERE "id" = 'surviving-auth-agent'`)).rows).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_capability_grant" WHERE "agent_id" = 'surviving-auth-agent'`)).rows,
		).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "approval_request" WHERE "agent_id" = 'surviving-auth-agent'`)).rows,
		).toHaveLength(1);

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'surviving-agent'`);
		await expectRuntimeGraphDeleted(pglite, "surviving-auth-agent", "shared-auth-host");
	});

	test("preserves an Agent Auth graph referenced by another Yello agent's live link", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "historical-agent", "historical-agent", "agent");
		await insertUser(pglite, "live-agent", "live-agent", "agent");
		await insertRuntimeGraph(pglite, {
			yelloAgentUserId: "live-agent",
			authAgentId: "shared-auth-agent",
			authHostId: "shared-link-host",
		});
		await pglite.query(
			`INSERT INTO "agent_runtime_link"
				("id", "yello_agent_user_id", "auth_agent_id", "auth_host_id", "approval_request_id", "status", "revoked_at")
			 VALUES
				('historical-link', 'historical-agent', 'shared-auth-agent', 'shared-link-host', 'historical-approval', 'revoked', now())`,
		);

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'historical-agent'`);

		expect(
			(await pglite.query(`SELECT 1 FROM "agent_runtime_link" WHERE "id" = 'historical-link'`)).rows,
		).toHaveLength(0);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_runtime_link" WHERE "id" = 'link-shared-auth-agent'`)).rows,
		).toHaveLength(1);
		expect((await pglite.query(`SELECT 1 FROM "agent" WHERE "id" = 'shared-auth-agent'`)).rows).toHaveLength(1);
		expect((await pglite.query(`SELECT 1 FROM "agent_host" WHERE "id" = 'shared-link-host'`)).rows).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "agent_capability_grant" WHERE "agent_id" = 'shared-auth-agent'`)).rows,
		).toHaveLength(1);
		expect(
			(await pglite.query(`SELECT 1 FROM "approval_request" WHERE "agent_id" = 'shared-auth-agent'`)).rows,
		).toHaveLength(1);

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'live-agent'`);
		await expectRuntimeGraphDeleted(pglite, "shared-auth-agent", "shared-link-host");
	});

	test("uses an authoritative runtime link to clean a legacy role-drifted Yello user", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "ordinary-user", "ordinary-user");
		await insertRuntimeGraph(pglite, {
			yelloAgentUserId: "ordinary-user",
			authAgentId: "ordinary-auth-agent",
			authHostId: "ordinary-auth-host",
		});

		await pglite.query(`DELETE FROM "user" WHERE "id" = 'ordinary-user'`);

		await expectRuntimeGraphDeleted(pglite, "ordinary-auth-agent", "ordinary-auth-host");
	});

	test("enforces ownership scope, foreign keys, and expected indexes", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "owner", "owner");
		await insertUser(pglite, "owned-agent", "owned-agent", "agent");
		await insertOrganization(pglite, "owner-org", "owner-org");
		await insertUser(pglite, "human-agent-target", "human-agent-target");

		await expect(
			pglite.query(
				`INSERT INTO "agent_ownership" ("id", "agent_user_id", "owner_type", "owner_user_id") VALUES ('human-as-agent', 'human-agent-target', 'user', 'owner')`,
			),
		).rejects.toThrow(/agent ownership requires an agent-role user|check constraint/);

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

	test("binds runtime links to existing Agent Auth agents and hosts with cascading cleanup", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "runtime-fk-agent", "runtime-fk-agent", "agent");
		await insertAuthRuntime(pglite, { authAgentId: "existing-auth-agent", authHostId: "existing-auth-host" });

		const insertLink = (id: string, authAgentId: string, authHostId: string) =>
			pglite.query(
				`INSERT INTO "agent_runtime_link"
					("id", "yello_agent_user_id", "auth_agent_id", "auth_host_id", "approval_request_id", "status")
				 VALUES ($1, 'runtime-fk-agent', $2, $3, $4, 'active')`,
				[id, authAgentId, authHostId, `approval-${id}`],
			);

		await expect(insertLink("missing-agent-link", "missing-auth-agent", "existing-auth-host")).rejects.toThrow(
			/agent_runtime_link_auth_agent_id_agent_id_fk|foreign key/,
		);
		await expect(insertLink("missing-host-link", "existing-auth-agent", "missing-auth-host")).rejects.toThrow(
			/agent_runtime_link_auth_host_id_agent_host_id_fk|foreign key/,
		);

		const foreignKeys = await pglite.query<{ constraint_name: string; delete_rule: string }>(
			`SELECT constraint_name, delete_rule
			 FROM information_schema.referential_constraints
			 WHERE constraint_name IN (
				'agent_runtime_link_auth_agent_id_agent_id_fk',
				'agent_runtime_link_auth_host_id_agent_host_id_fk'
			 )
			 ORDER BY constraint_name`,
		);
		expect(foreignKeys.rows).toEqual([
			{ constraint_name: "agent_runtime_link_auth_agent_id_agent_id_fk", delete_rule: "CASCADE" },
			{ constraint_name: "agent_runtime_link_auth_host_id_agent_host_id_fk", delete_rule: "CASCADE" },
		]);

		await insertLink("agent-cascade-link", "existing-auth-agent", "existing-auth-host");
		await pglite.query(`DELETE FROM "agent" WHERE "id" = 'existing-auth-agent'`);
		expect((await pglite.query(`SELECT 1 FROM "agent_runtime_link" WHERE "id" = 'agent-cascade-link'`)).rows).toEqual(
			[],
		);

		await insertAuthRuntime(pglite, { authAgentId: "host-cascade-agent", authHostId: "host-cascade-host" });
		await insertLink("host-cascade-link", "host-cascade-agent", "host-cascade-host");
		await pglite.query(`DELETE FROM "agent_host" WHERE "id" = 'host-cascade-host'`);
		expect((await pglite.query(`SELECT 1 FROM "agent_runtime_link" WHERE "id" = 'host-cascade-link'`)).rows).toEqual(
			[],
		);
		expect((await pglite.query(`SELECT 1 FROM "agent" WHERE "id" = 'host-cascade-agent'`)).rows).toEqual([]);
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
		await insertAuthRuntime(pglite, { authAgentId: "auth-runtime", authHostId: "auth-host" });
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
		await pglite.query(
			`UPDATE "agent_runtime_link" SET "status" = 'revoked', "revoked_at" = now() WHERE "id" = 'pending-link'`,
		);
		await insertLink("active-link", "active");
	});

	test("enforces the runtime-link state machine atomically", async () => {
		await applyBaseline(pglite);
		await insertUser(pglite, "state-agent", "state-agent", "agent");

		const insertLink = async (id: string, status: string, claimToken: string | null, revokedAt: Date | null) => {
			await insertAuthRuntime(pglite, { authAgentId: `auth-${id}`, authHostId: `host-${id}` });
			return pglite.query(
				`INSERT INTO "agent_runtime_link"
					("id", "yello_agent_user_id", "auth_agent_id", "auth_host_id", "approval_request_id", "status", "claim_token", "revoked_at")
				 VALUES ($1, 'state-agent', $2, $3, $4, $5, $6, $7)`,
				[id, `auth-${id}`, `host-${id}`, `approval-${id}`, status, claimToken, revokedAt],
			);
		};

		for (const [id, status, claimToken, revokedAt] of [
			["valid-pending", "pending", null, null],
			["valid-approving", "approving", "claim-valid", null],
			["valid-active", "active", null, null],
			["valid-revoked", "revoked", null, new Date("2026-01-01T00:00:00Z")],
		] as const) {
			await expect(insertLink(id, status, claimToken, revokedAt)).resolves.toBeDefined();
		}

		for (const [id, status, claimToken, revokedAt, constraint] of [
			["invalid-status", "unknown", null, null, "agentRuntimeLink_status_check"],
			["pending-token", "pending", "claim", null, "agentRuntimeLink_claimToken_check"],
			["active-token", "active", "claim", null, "agentRuntimeLink_claimToken_check"],
			["revoked-token", "revoked", "claim", new Date(), "agentRuntimeLink_claimToken_check"],
			["approving-no-token", "approving", null, null, "agentRuntimeLink_claimToken_check"],
			["pending-revoked-at", "pending", null, new Date(), "agentRuntimeLink_revokedAt_check"],
			["approving-revoked-at", "approving", "claim", new Date(), "agentRuntimeLink_revokedAt_check"],
			["active-revoked-at", "active", null, new Date(), "agentRuntimeLink_revokedAt_check"],
			["revoked-no-time", "revoked", null, null, "agentRuntimeLink_revokedAt_check"],
		] as const) {
			await expect(insertLink(id, status, claimToken, revokedAt)).rejects.toThrow(
				new RegExp(`${constraint}|check constraint`),
			);
		}

		await expect(
			pglite.query(
				`UPDATE "agent_runtime_link"
				 SET "status" = 'active', "claim_token" = 'leftover-claim'
				 WHERE "id" = 'valid-pending'`,
			),
		).rejects.toThrow(/agentRuntimeLink_claimToken_check|check constraint/);
		expect(
			(
				await pglite.query<{ status: string; claim_token: string | null; revoked_at: Date | null }>(
					`SELECT "status", "claim_token", "revoked_at" FROM "agent_runtime_link" WHERE "id" = 'valid-pending'`,
				)
			).rows,
		).toEqual([{ status: "pending", claim_token: null, revoked_at: null }]);
	});
});
