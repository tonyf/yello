import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { toJsonb } from "../src/db/jsonb";

const url = process.env.JSONB_TEST_DATABASE_URL;
if (!url) throw new Error("JSONB_TEST_DATABASE_URL must point to a test PostgreSQL database");
const payload = { content: "synthetic", signature: { createdAt: "2026-09-05T00:00:00.000Z" } };
const table = pgTable("jsonb_roundtrip", { id: text().primaryKey(), value: jsonb() });

for (const prepare of [false, true]) {
	const client: SQL = new SQL({ url, prepare, max: 1 });
	try {
		await client`CREATE TEMP TABLE jsonb_roundtrip (id text PRIMARY KEY, value jsonb)`;
		const db = drizzle({ client });
		await db.insert(table).values({ id: "message", value: toJsonb(payload) });
		assert.deepEqual((await db.select().from(table))[0]?.value, payload);
		await db.update(table).set({ value: toJsonb(["grant-a", "grant-b"]) });
		assert.deepEqual((await db.select().from(table))[0]?.value, ["grant-a", "grant-b"]);

		// Exercise the repair against old double-encoded records and valid records.
		await client`CREATE TEMP TABLE chat_message_delivery (message jsonb, append jsonb, "pendingRevealGrantIds" jsonb)`;
		for (const name of ["chat_policy", "connection_preference", "connection_request"]) {
			await client.unsafe(`CREATE TEMP TABLE "${name}" (policy jsonb)`);
		}
		const encodedMessage = JSON.stringify(JSON.stringify(payload));
		const encodedArray = JSON.stringify(JSON.stringify(["grant-a"]));
		await client`INSERT INTO chat_message_delivery VALUES (${encodedMessage}::text::jsonb, NULL, ${encodedArray}::text::jsonb)`;
		await client`INSERT INTO chat_message_delivery VALUES (${JSON.stringify(payload)}::text::jsonb, NULL, '[]')`;
		const migration = await readFile(
			new URL("../drizzle/20260905225004_repair_jsonb_encoding/migration.sql", import.meta.url),
			"utf8",
		);
		for (const statement of migration.split("--> statement-breakpoint")) await client.unsafe(statement);
		const repaired = await client<Array<{ message: typeof payload; pendingRevealGrantIds: string[] }>>`
			SELECT message, "pendingRevealGrantIds" FROM chat_message_delivery`;
		assert.deepEqual(
			repaired.map((row) => row.message),
			[payload, payload],
		);
		assert.deepEqual(
			repaired.map((row) => row.pendingRevealGrantIds).sort((a, b) => a.length - b.length),
			[[], ["grant-a"]],
		);
		console.log(`JSONB insert, update, and repair passed (prepare=${prepare})`);
	} finally {
		await client.close();
	}
}
