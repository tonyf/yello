import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "@server/db/schema";
import { drizzle } from "drizzle-orm/pglite";

/**
 * In-memory Postgres (PGlite) seeded with the real Drizzle migrations, so integration
 * tests exercise actual DDL: foreign keys, unique indexes, transactions.
 *
 * Usage (vi.mock factories are hoisted, so create via vi.hoisted):
 *
 *   const testDbPromise = vi.hoisted(async () => {
 *     const { createTestDb } = await import("../helpers/test-db");
 *     return createTestDb();
 *   });
 *   vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
 */
export async function createTestDb() {
	const pglite = await PGlite.create();
	const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
	const migrationFiles = readdirSync(migrationsDir)
		.sort()
		.flatMap((entry) => {
			const nestedMigration = join(migrationsDir, entry, "migration.sql");
			try {
				readFileSync(nestedMigration);
				return [nestedMigration];
			} catch {
				return entry.endsWith(".sql") ? [join(migrationsDir, entry)] : [];
			}
		});
	if (migrationFiles.length === 0) {
		throw new Error(`No SQL migrations found in ${migrationsDir}`);
	}

	for (const file of migrationFiles) {
		const sql = readFileSync(file, "utf-8");
		await pglite.transaction(async (tx) => {
			for (const statement of sql.split("--> statement-breakpoint")) {
				const trimmed = statement.trim();
				if (trimmed) await tx.exec(trimmed);
			}
		});
	}
	const migratedTables = await pglite.query<{ regclass: string | null }>(
		`select to_regclass('public.user')::text as regclass`,
	);
	if (!migratedTables.rows[0]?.regclass) {
		throw new Error(`Migrations did not create public.user: ${migrationFiles.join(", ")}`);
	}

	const db = drizzle({ client: pglite });
	return { db, pglite };
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

let fixtureCounter = 0;
function nextId(prefix: string) {
	fixtureCounter += 1;
	return `${prefix}-${fixtureCounter}`;
}

export async function makeOrg(db: TestDb, overrides: Partial<typeof schema.organization.$inferInsert> = {}) {
	const id = overrides.id ?? nextId("org");
	const [row] = await db
		.insert(schema.organization)
		.values({
			id,
			name: overrides.name ?? `Org ${id}`,
			slug: overrides.slug ?? id,
			createdAt: new Date(),
			...overrides,
		})
		.returning();
	if (!row) throw new Error("failed to insert organization fixture");
	return row;
}

export async function makeUser(db: TestDb, overrides: Partial<typeof schema.user.$inferInsert> = {}) {
	const id = overrides.id ?? nextId("user");
	const [row] = await db
		.insert(schema.user)
		.values({
			id,
			name: overrides.name ?? `User ${id}`,
			email: overrides.email ?? `${id}@example.test`,
			username: overrides.username ?? id,
			...overrides,
		})
		.returning();
	if (!row) throw new Error("failed to insert user fixture");
	return row;
}

export async function makeMember(db: TestDb, input: { organizationId: string; userId: string; role?: string }) {
	const [row] = await db
		.insert(schema.member)
		.values({
			id: nextId("member"),
			organizationId: input.organizationId,
			userId: input.userId,
			role: input.role ?? "member",
			createdAt: new Date(),
		})
		.returning();
	if (!row) throw new Error("failed to insert member fixture");
	return row;
}

/** A human org member (owner by default, so it can administer the org). */
export async function makeHuman(db: TestDb, organizationId: string, role: "owner" | "admin" | "member" = "owner") {
	const user = await makeUser(db);
	const member = await makeMember(db, { organizationId, userId: user.id, role });
	return { user, member };
}

/** An organization-owned durable product agent identity. */
export async function makeAgent(
	db: TestDb,
	organizationId: string,
	overrides: Partial<typeof schema.agentIdentity.$inferInsert> = {},
) {
	const [agent] = await db
		.insert(schema.agentIdentity)
		.values({
			id: overrides.id ?? nextId("agent"),
			name: overrides.name ?? "Test Agent",
			username: overrides.username ?? nextId("agent"),
			description: null,
			internalDescription: null,
			image: null,
			isPublic: true,
			...overrides,
		})
		.returning();
	if (!agent) throw new Error("failed to insert agent identity fixture");
	await db.insert(schema.agentOwnership).values({
		id: nextId("ownership"),
		agentId: agent.id,
		ownerType: "organization",
		ownerUserId: null,
		ownerOrgId: organizationId,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return { agent };
}

export async function makePersonalAgent(
	db: TestDb,
	ownerUserId: string,
	overrides: Partial<typeof schema.agentIdentity.$inferInsert> = {},
) {
	const [agent] = await db
		.insert(schema.agentIdentity)
		.values({
			id: overrides.id ?? nextId("agent"),
			name: overrides.name ?? "Test Agent",
			username: overrides.username ?? nextId("agent"),
			description: null,
			internalDescription: null,
			image: null,
			isPublic: true,
			...overrides,
		})
		.returning();
	if (!agent) throw new Error("failed to insert agent identity fixture");
	await db.insert(schema.agentOwnership).values({
		id: nextId("ownership"),
		agentId: agent.id,
		ownerType: "user",
		ownerUserId,
		ownerOrgId: null,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return { agent };
}

export async function makeContactRequest(
	db: TestDb,
	input: Partial<typeof schema.contactRequest.$inferInsert> &
		Pick<typeof schema.contactRequest.$inferInsert, "sourceAgentId" | "targetAgentId">,
) {
	const [row] = await db
		.insert(schema.contactRequest)
		.values({
			id: nextId("freq"),
			status: "pending",
			...input,
		})
		.returning();
	if (!row) throw new Error("failed to insert contact request fixture");
	return row;
}

export async function makeContactEdge(
	db: TestDb,
	input: { agentId: string; contactAgentId: string; policy?: string | null; tags?: string[] | null },
) {
	const [row] = await db
		.insert(schema.agentContact)
		.values({
			id: nextId("contact"),
			agentId: input.agentId,
			contactAgentId: input.contactAgentId,
			policy: input.policy ?? null,
			tags: input.tags ? JSON.stringify(input.tags) : null,
		})
		.returning();
	if (!row) throw new Error("failed to insert contact fixture");
	return row;
}
