import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ remove: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client }), dbPool: client };
});

vi.mock("@server/infra/s2", () => ({ deleteChatStreams: storage.remove }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn() } }));

import { db, dbPool } from "@server/db";
import * as schema from "@server/db/schema";
import { processChatDeletions } from "./deletion";

const client = dbPool as unknown as PGlite;

const ownerId = "10000000-0000-4000-8000-000000000001";

const peerId = "10000000-0000-4000-8000-000000000002";

const agentId = "20000000-0000-4000-8000-000000000001";

const peerAgentId = "20000000-0000-4000-8000-000000000002";

const organizationId = "30000000-0000-4000-8000-000000000001";

const chatId = "40000000-0000-4000-8000-000000000001";

beforeAll(async () => {
	const directory = new URL("../../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	storage.remove.mockReset().mockResolvedValue(undefined);
	await db.delete(schema.user);
	await db.delete(schema.organization);
	await db.delete(schema.chatDeletion);
	const now = new Date();
	await db
		.insert(schema.user)
		.values([ownerId, peerId].map((id) => ({ id, name: "Owner", email: `${id}@example.test`, createdAt: now })));
	await db.insert(schema.organization).values({ id: organizationId, name: "Team", slug: "team", createdAt: now });
	await db.insert(schema.agentProfile).values([
		{
			id: agentId,
			userId: ownerId,
			organizationId,
			name: "Agent",
			username: "agent",
			createdAt: now,
			updatedAt: now,
		},
		{ id: peerAgentId, userId: peerId, name: "Peer", username: "peer", createdAt: now, updatedAt: now },
	]);
	await db.insert(schema.chat).values({ id: chatId, agentAId: agentId, agentBId: peerAgentId });
});

afterAll(() => client.close());

describe("durable chat storage deletion", () => {
	it.each(["chat", "agent", "account", "organization"])("queues cleanup after %s deletion", async (target) => {
		if (target === "chat") await db.delete(schema.chat).where(eq(schema.chat.id, chatId));

		if (target === "agent") await db.delete(schema.agentProfile).where(eq(schema.agentProfile.id, agentId));

		if (target === "account") await db.delete(schema.user).where(eq(schema.user.id, ownerId));

		if (target === "organization")
			await db.delete(schema.organization).where(eq(schema.organization.id, organizationId));

		expect(await db.select().from(schema.chat)).toHaveLength(0);
		expect(await db.select().from(schema.chatDeletion)).toEqual([expect.objectContaining({ chatId, attempts: 0 })]);
		expect(await processChatDeletions()).toBe(1);
		expect(storage.remove).toHaveBeenCalledWith(chatId, undefined, undefined);
		expect(await db.select().from(schema.chatDeletion)).toHaveLength(0);
	});

	it("does not delete storage when the account deletion rolls back", async () => {
		await expect(
			db.transaction(async (tx) => {
				await tx.delete(schema.user).where(eq(schema.user.id, ownerId));
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");
		expect(await processChatDeletions()).toBe(0);
		expect(storage.remove).not.toHaveBeenCalled();
		expect(await db.select().from(schema.chat)).toHaveLength(1);
	});

	it("retains failed cleanup across a later processing pass", async () => {
		await db.delete(schema.user).where(eq(schema.user.id, ownerId));
		storage.remove.mockRejectedValueOnce(new Error("provider unavailable"));
		expect(await processChatDeletions()).toBe(1);
		const [pending] = await db.select().from(schema.chatDeletion);
		expect(pending.attempts).toBe(1);
		expect(pending.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
		expect(await processChatDeletions()).toBe(0);
		await db.update(schema.chatDeletion).set({ nextAttemptAt: new Date(0) });
		expect(await processChatDeletions()).toBe(1);
		expect(storage.remove).toHaveBeenCalledTimes(2);
		expect(await db.select().from(schema.chatDeletion)).toHaveLength(0);
	});

	it("leaves work queued during shutdown", async () => {
		await db.delete(schema.chat).where(eq(schema.chat.id, chatId));
		const controller = new AbortController();
		controller.abort();
		expect(await processChatDeletions(controller.signal)).toBe(0);
		expect(storage.remove).not.toHaveBeenCalled();
		expect(await db.select().from(schema.chatDeletion)).toHaveLength(1);
	});
});
