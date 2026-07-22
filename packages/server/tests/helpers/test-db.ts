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
		.filter((file) => file.endsWith(".sql"))
		.sort();

	for (const file of migrationFiles) {
		const sql = readFileSync(join(migrationsDir, file), "utf-8");
		await pglite.transaction(async (tx) => {
			for (const statement of sql.split("--> statement-breakpoint")) {
				const trimmed = statement.trim();
				if (trimmed) await tx.exec(trimmed);
			}
		});
	}

	const db = drizzle(pglite);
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

/** An org-owned agent user. */
export async function makeAgent(
	db: TestDb,
	organizationId: string,
	overrides: Partial<typeof schema.user.$inferInsert> = {},
) {
	const user = await makeUser(db, {
		role: "agent",
		agentAuthId: nextId("agent-auth"),
		isPublic: true,
		...overrides,
	});
	await db.insert(schema.agentOwnership).values({
		id: nextId("ownership"),
		agentUserId: user.id,
		ownerType: "organization",
		ownerUserId: null,
		ownerOrgId: organizationId,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return { user };
}

export async function makePersonalAgent(
	db: TestDb,
	ownerUserId: string,
	overrides: Partial<typeof schema.user.$inferInsert> = {},
) {
	const user = await makeUser(db, {
		role: "agent",
		agentAuthId: nextId("agent-auth"),
		isPublic: true,
		...overrides,
	});
	await db.insert(schema.agentOwnership).values({
		id: nextId("ownership"),
		agentUserId: user.id,
		ownerType: "user",
		ownerUserId,
		ownerOrgId: null,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return { user };
}

export async function makeContactRequest(
	db: TestDb,
	input: Partial<typeof schema.contactRequest.$inferInsert> &
		Pick<typeof schema.contactRequest.$inferInsert, "sourceAgentUserId" | "targetAgentUserId">,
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
	input: { agentUserId: string; contactUserId: string; policy?: string | null; tags?: string[] | null },
) {
	const [row] = await db
		.insert(schema.agentContact)
		.values({
			id: nextId("contact"),
			agentUserId: input.agentUserId,
			contactUserId: input.contactUserId,
			policy: input.policy ?? null,
			tags: input.tags ? JSON.stringify(input.tags) : null,
		})
		.returning();
	if (!row) throw new Error("failed to insert contact fixture");
	return row;
}
