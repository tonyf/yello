import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

describe("chat migration baseline", () => {
	test("boots as a fresh PostgreSQL schema with UUID chat foreign keys", async () => {
		const { pglite } = await createTestDb();
		try {
			const result = await pglite.query<{ table_name: string; data_type: string }>(`
				select table_name, data_type
				from information_schema.columns
				where column_name = 'chatId'
				  and table_name in ('chat_policy', 'chat_read_cursor', 'chat_share_grant', 'chat_permission_request')
				order by table_name
			`);
			expect(result.rows).toEqual([
				{ table_name: "chat_permission_request", data_type: "uuid" },
				{ table_name: "chat_policy", data_type: "uuid" },
				{ table_name: "chat_read_cursor", data_type: "uuid" },
				{ table_name: "chat_share_grant", data_type: "uuid" },
			]);
		} finally {
			await pglite.close();
		}
	});

	test("does not include removed durable-send or message-webhook tables", () => {
		const sql = readdirSync(migrationsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => join(migrationsDir, entry.name, "migration.sql"))
			.filter(existsSync)
			.map((path) => readFileSync(path, "utf8"))
			.join("\n");

		expect(sql).not.toContain('"chat_send_intent"');
		expect(sql).not.toContain('"chat_message_rejection"');
		expect(sql).not.toContain('"agent_webhook_delivery_attempt"');
		expect(sql).not.toContain("client_message_id");
		expect(sql).toContain('CREATE TABLE "chat_policy"');
		expect(sql).toContain('"approvedAt" timestamp');
		expect(sql).toContain('"deniedAt" timestamp');
		const requestTable = sql.match(/CREATE TABLE "chat_permission_request" \([\s\S]*?\n\);/)?.[0] ?? "";
		expect(requestTable).not.toContain('"status"');
		expect(requestTable).not.toContain('"requestedByAgentId"');
	});

	test("installs the contact mutation fence used by chat writes", async () => {
		const { pglite } = await createTestDb();
		try {
			const result = await pglite.query<{ trigger_name: string }>(`
				select distinct trigger_name
				from information_schema.triggers
				where event_object_table = 'contact'
				  and trigger_name = 'contact_pair_mutation_lock'
			`);
			expect(result.rows).toEqual([{ trigger_name: "contact_pair_mutation_lock" }]);
		} finally {
			await pglite.close();
		}
	});
});
