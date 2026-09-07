import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const upstream = vi.hoisted(() => ({ list: vi.fn(), tail: vi.fn(), read: vi.fn() }));
vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const { authRelations } = await import("@server/db/schema/auth");
	const { mergeRelationDefinitions } = await import("@server/db/merge-relations");
	const client = new PGlite();
	return { db: drizzle({ client, relations: mergeRelationDefinitions(authRelations, relations) }), dbPool: client };
});
vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));
vi.mock("@server/features/auth/auth", () => ({ auth: {} }));
vi.mock("@server/infra/s2", () => ({
	chatStreamName: (id: string) => `chats/${id}`,
	useChatStore: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("basin", {
			streams: { list: upstream.list },
			stream: () => ({ checkTail: upstream.tail, read: upstream.read }),
		});
		await next();
	},
}));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { DeliveryPollResponse, DeliverySourcePage } from "@server/protocol/delivery";
import delivery from "./delivery";

const client = dbPool as unknown as PGlite;
const ownerId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";
const identityId = "30000000-0000-4000-8000-000000000001";
const generation = "2026-09-07T00:00:00.000Z";
const capabilities = ["chats:list", "chats:read"];

function app(grants = capabilities) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", { id: ownerId, name: "Owner", email: "owner@test.local" });
			c.set("agentSession", {
				userId: ownerId,
				user: { id: ownerId, name: "Owner", email: "owner@test.local" },
				agent: { id: runtimeId, capabilityGrants: grants.map((capability) => ({ capability, status: "active" })) },
			} as NonNullable<AuthType["agentSession"]>);
			await next();
		})
		.route("/delivery", delivery);
}

beforeAll(async () => {
	const root = new URL("../../drizzle/", import.meta.url);
	for (const dir of (await readdir(root)).sort())
		await client.exec(await readFile(new URL(`${dir}/migration.sql`, root), "utf8"));
}, 30_000);
afterAll(() => client.close());
beforeEach(async () => {
	vi.resetAllMocks();
	await db.delete(s.user);
	const now = new Date();
	await db
		.insert(s.user)
		.values({ id: ownerId, name: "Owner", email: "owner@test.local", createdAt: now, updatedAt: now });
	await db
		.insert(s.agentHost)
		.values({ id: "host", userId: ownerId, status: "active", createdAt: now, updatedAt: now });
	await db.insert(s.agentAuth).values({
		id: runtimeId,
		userId: ownerId,
		hostId: "host",
		status: "active",
		mode: "delegated",
		name: "Runtime",
		publicKey: "test",
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(s.agentProfile).values({
		id: identityId,
		userId: ownerId,
		agentAuthId: runtimeId,
		name: "Identity",
		username: "identity",
		kind: "persistent",
		createdAt: now,
		updatedAt: now,
	});
	for (const capability of capabilities)
		await db
			.insert(s.agentCapabilityGrant)
			.values({ agentId: runtimeId, capability, status: "active", createdAt: now, updatedAt: now });
	upstream.list.mockImplementation(async ({ prefix }: { prefix: string }) => ({
		streams: [{ name: prefix, createdAt: new Date(generation) }],
	}));
	upstream.tail.mockResolvedValue({ tail: { seqNum: 0 } });
});

async function addChat(n: number) {
	const suffix = n.toString().padStart(12, "0");
	const peerId = `40000000-0000-4000-8000-${suffix}`;
	const chatId = `50000000-0000-4000-8000-${suffix}`;
	await db.insert(s.agentProfile).values({
		id: peerId,
		userId: ownerId,
		name: "Peer",
		username: `peer-${n}`,
		kind: "persistent",
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.insert(s.chat).values({ id: chatId, agentAId: identityId, agentBId: peerId });
	return chatId;
}

function poll(chatId: string, requestedIdentity = identityId) {
	return app().request("/delivery/poll", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ identityId: requestedIdentity, sources: [{ chatId, generation, position: "0" }] }),
	});
}

describe("delivery API using existing runtime authorization", () => {
	it("paginates all chats and discovers newly created chats on the next scan", async () => {
		for (let n = 1; n <= 25; n++) await addChat(n);
		const first = DeliverySourcePage.parse(await (await app().request("/delivery/sources")).json());
		expect(first.sources).toHaveLength(24);
		expect(first.next).toBe(first.sources[23]?.chatId);
		const second = DeliverySourcePage.parse(
			await (await app().request(`/delivery/sources?after=${first.next}`)).json(),
		);
		expect(second.sources).toHaveLength(1);
		expect(second.next).toBeNull();
		const added = await addChat(0);
		const rescan = DeliverySourcePage.parse(await (await app().request("/delivery/sources")).json());
		expect(rescan.sources[0]?.chatId).toBe(added);
	});

	it("lets two receivers read the same range without writing a server cursor", async () => {
		const chatId = await addChat(1);
		const [a, b] = await Promise.all([poll(chatId), poll(chatId)]);
		expect(a.status).toBe(200);
		expect(DeliveryPollResponse.parse(await a.json())).toEqual(DeliveryPollResponse.parse(await b.json()));
		expect(await db.select().from(s.chatReadCursor)).toHaveLength(0);
	});

	it("checks both token capabilities before querying upstream storage", async () => {
		for (const grants of [["chats:read"], ["chats:list"]]) {
			const response = await app(grants).request("/delivery/sources");
			expect(response.status).toBe(403);
		}
		expect(upstream.list).not.toHaveBeenCalled();
	});

	it("rejects another identity and unauthorized source IDs before any S2 read", async () => {
		const chatId = await addChat(1);
		expect((await poll(chatId, crypto.randomUUID())).status).toBe(401);
		expect((await poll(crypto.randomUUID())).status).toBe(403);
		expect(upstream.list).not.toHaveBeenCalled();
	});

	it.each([
		"runtime",
		"host",
		"capability",
		"binding",
	])("rechecks %s authorization after upstream work", async (change) => {
		const chatId = await addChat(1);
		upstream.tail.mockImplementation(async () => {
			if (change === "runtime")
				await db.update(s.agentAuth).set({ status: "revoked" }).where(eq(s.agentAuth.id, runtimeId));
			if (change === "host")
				await db.update(s.agentHost).set({ status: "revoked" }).where(eq(s.agentHost.id, "host"));
			if (change === "capability")
				await db
					.update(s.agentCapabilityGrant)
					.set({ status: "revoked" })
					.where(eq(s.agentCapabilityGrant.agentId, runtimeId));
			if (change === "binding")
				await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, identityId));
			return { tail: { seqNum: 0 } };
		});
		const response = await poll(chatId);
		expect([401, 403]).toContain(response.status);
		expect(await response.json()).not.toHaveProperty("batches");
	});
});
