import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SQL } from "bun";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { z } from "zod";
import { toJsonb } from "../src/db/jsonb";

const url = process.env.JSONB_TEST_DATABASE_URL;

if (!url) throw new Error("JSONB_TEST_DATABASE_URL must point to a test PostgreSQL database");

const content = 'Synthetic 雪 🧪 — "quoted", apostrophe\'s, backslash \\ and newline\n';

const message = {
	content,
	signature: { createdAt: "2026-09-05T00:00:00.000Z", metadata: { optional: null, labels: ["α", "β"] } },
};

const append = {
	start: { seqNum: 0, timestamp: "2026-09-05T00:00:00.000Z" },
	end: { seqNum: 1, timestamp: "2026-09-05T00:00:01.000Z" },
	tail: { seqNum: 1, timestamp: "2026-09-05T00:00:01.000Z" },
};

const policy = { pii: { email: "ask", phone: "redact" }, topics: [content, "日本語", ""] };

const grantIds = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];

const tables = {
	chat_message_delivery: { message, append, pendingRevealGrantIds: grantIds },
	chat_policy: { policy },
	connection_preference: { policy: { ...policy, pii: { email: "allow" } } },
	connection_request: { policy: { ...policy, topics: ["request", content] } },
};

const roundtrip = pgTable("jsonb_roundtrip", { id: text().primaryKey(), value: jsonb() });

const migration = await readFile(
	new URL("../drizzle/20260905225004_repair_jsonb_encoding/migration.sql", import.meta.url),
	"utf8",
);

// Names originate exclusively from the fixed fixture definitions above.
const quote = (name: string) => `"${name}"`;

type JsonValue = z.infer<ReturnType<typeof z.json>>;

// The fixtures contain only JSON objects, arrays, and null.
const kind = (value: JsonValue | undefined) => (value === null ? "null" : Array.isArray(value) ? "array" : "object");

const fixtureIds = ["corrupt", "corrupt-json-null", "valid", "sql-null", "json-null"] as const;

type FixtureId = (typeof fixtureIds)[number];

type Row = Record<string, JsonValue> & { id: FixtureId; tuple: string };

for (const prepare of [false, true]) {
	const client: SQL = new SQL({ url, prepare, max: 1 });

	try {
		// Pin one connection so every statement sees the same temporary tables. Restrict
		// name resolution as well: the migration must never touch persistent app tables.
		await client`SET search_path TO pg_temp`;
		await client`CREATE TEMP TABLE jsonb_roundtrip (id text PRIMARY KEY, value jsonb)`;
		const db = drizzle({ client });
		const values = [message, append, policy, grantIds, [], {}, null];

		for (const [index, value] of values.entries()) {
			const id = String(index);
			await db.insert(roundtrip).values({ id, value: toJsonb(value) });
			const [inserted] = await db.select().from(roundtrip).where(eq(roundtrip.id, id));
			assert.deepEqual(inserted?.value, value, `insert ${id}, prepare=${prepare}`);
			const replacement = values[(index + 1) % values.length];
			await db
				.update(roundtrip)
				.set({ value: toJsonb(replacement) })
				.where(eq(roundtrip.id, id));
			const [updated] = await db.select().from(roundtrip).where(eq(roundtrip.id, id));
			assert.deepEqual(updated?.value, replacement, `update ${id}, prepare=${prepare}`);

			const [stored] = await client`SELECT jsonb_typeof(value) AS type, value IS NULL AS sql_null
				FROM jsonb_roundtrip WHERE id = ${id}`;

			assert.equal(stored.type, kind(replacement));
			assert.equal(stored.sql_null, false, "toJsonb(null) must store JSON null, not SQL NULL");
		}

		async function snapshot(name: string, columns: string[]): Promise<Row[]> {
			const fields = columns.flatMap((column) => [
				quote(column),
				`jsonb_typeof(${quote(column)}) AS ${quote(`${column}_type`)}`,
			]);

			return client.unsafe(`SELECT id, ctid::text AS tuple, ${fields.join(", ")}
				FROM ${quote(name)} ORDER BY id`);
		}

		const before = new Map<string, Row[]>();

		for (const [name, columns] of Object.entries(tables)) {
			await client.unsafe(`CREATE TEMP TABLE ${quote(name)} (id text PRIMARY KEY,
				${Object.keys(columns)
					.map((column) => `${quote(column)} jsonb`)
					.join(", ")})`);

			for (const id of fixtureIds) {
				const parameters = Object.values(columns).map((value) => {
					if (id === "sql-null") return null;
					const serialized = JSON.stringify(id.endsWith("json-null") ? null : value);

					return id.startsWith("corrupt") ? JSON.stringify(serialized) : serialized;
				});

				await client.unsafe(
					`INSERT INTO ${quote(name)} VALUES ($1, ${parameters.map((_, index) => `$${index + 2}::text::jsonb`).join(", ")})`,
					[id, ...parameters],
				);
			}

			const rows = await snapshot(name, Object.keys(columns));

			for (const row of rows.filter((row) => row.id.startsWith("corrupt"))) {
				for (const column of Object.keys(columns)) assert.equal(row[`${column}_type`], "string");
			}

			before.set(name, rows);
		}

		async function repair() {
			for (const statement of migration.split("--> statement-breakpoint")) {
				if (statement.trim()) await client.unsafe(statement);
			}
		}

		await repair();
		const after = new Map<string, Row[]>();

		for (const [name, columns] of Object.entries(tables)) {
			const rows = await snapshot(name, Object.keys(columns));
			assert.equal(rows.length, fixtureIds.length);

			for (const row of rows) {
				for (const [column, value] of Object.entries(columns)) {
					const isNull = row.id.includes("null");
					assert.deepEqual(row[column], isNull ? null : value, `${name}.${column}, ${row.id}, prepare=${prepare}`);
					assert.equal(row[`${column}_type`], row.id === "sql-null" ? null : kind(isNull ? null : value));
				}
			}

			// ctid detects unnecessary rewrites, even if the JSON value stays identical.
			const unchanged = (row: Row) => !row.id.startsWith("corrupt");
			assert.deepEqual(rows.filter(unchanged), before.get(name)?.filter(unchanged), `${name}: valid rows changed`);
			after.set(name, rows);
		}

		await repair();

		for (const [name, columns] of Object.entries(tables)) {
			assert.deepEqual(
				await snapshot(name, Object.keys(columns)),
				after.get(name),
				`${name}: repair is not idempotent`,
			);
		}

		console.log(
			`JSONB insert/update and all six repair columns passed: valid rows unchanged, repeat idempotent (prepare=${prepare})`,
		);
	} finally {
		await client.close();
	}
}
