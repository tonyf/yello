import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const upstream = vi.hoisted(() => ({ list: vi.fn(), tail: vi.fn(), read: vi.fn(), readSession: vi.fn() }));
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
			stream: () => ({ checkTail: upstream.tail, read: upstream.read, readSession: upstream.readSession }),
		});
		await next();
	},
}));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { DeliveryStreamEvent } from "@server/protocol/delivery";
import delivery from "./delivery";

if (!(dbPool instanceof PGlite)) throw new Error("Expected the PGlite test database");
const client = dbPool;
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
	upstream.readSession.mockImplementation(async () => new ReadableStream());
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

function subscribe(
	checkpoints: Array<{ chatId: string; generation: string; position: string }> = [],
	grants = capabilities,
	expiresAt?: number,
) {
	const abort = new AbortController();
	return {
		abort,
		response: app(grants).request("/delivery/stream", {
			method: "POST",
			signal: abort.signal,
			headers: {
				"content-type": "application/json",
				...(expiresAt
					? {
							authorization: `Bearer test.${Buffer.from(JSON.stringify({ exp: expiresAt })).toString("base64url")}.test`,
						}
					: {}),
			},
			body: JSON.stringify({ start: "resume", checkpoints }),
		}),
	};
}
async function initial(subscription: ReturnType<typeof subscribe>, untilError = false) {
	const response = await subscription.response;
	if (!response.body) throw new Error("Missing stream body");
	const reader = response.body.getReader();
	const events: Array<ReturnType<typeof DeliveryStreamEvent.parse>> = [];
	let buffer = "";
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) return events;
			buffer += new TextDecoder().decode(chunk.value);
			let boundary = buffer.indexOf("\n\n");
			while (boundary >= 0) {
				const block = buffer.slice(0, boundary);
				buffer = buffer.slice(boundary + 2);
				const data = block.split("\n").find((line) => line.startsWith("data: "));
				if (data) {
					const event = DeliveryStreamEvent.parse(JSON.parse(data.slice(6)));
					events.push(event);
					if ((!untilError && event.type === "initialized") || event.type === "error") return events;
				}
				boundary = buffer.indexOf("\n\n");
			}
		}
	} finally {
		subscription.abort.abort();
		await reader.cancel();
	}
}

describe("identity-scoped delivery SSE", () => {
	it("initializes all chats without a separate discovery endpoint", async () => {
		for (let n = 1; n <= 25; n++) await addChat(n);
		const events = await initial(subscribe());
		expect(events[0]).toEqual({ type: "hello", identityId, runtimeId });
		expect(events.filter((event) => event.type === "source")).toHaveLength(25);
		expect(events.at(-1)).toEqual({ type: "initialized" });
	});
	it("keeps independently supplied checkpoints without writing a shared cursor", async () => {
		const chatId = await addChat(1);
		upstream.tail.mockResolvedValue({ tail: { seqNum: 5 } });
		const a = await initial(subscribe([{ chatId, generation, position: "1" }]));
		const b = await initial(subscribe([{ chatId, generation, position: "4" }]));
		expect(a[1]).toMatchObject({ type: "source", source: { position: "1" } });
		expect(b[1]).toMatchObject({ type: "source", source: { position: "4" } });
		expect(await db.select().from(s.chatReadCursor)).toHaveLength(0);
	});
	it("requires both capabilities before touching upstream storage", async () => {
		for (const grants of [["chats:read"], ["chats:list"]])
			expect((await subscribe([], grants).response).status).toBe(403);
		expect(upstream.list).not.toHaveBeenCalled();
	});
	it("rejects unauthorized saved chats before any upstream read", async () => {
		const chatId = crypto.randomUUID();
		const response = await subscribe([{ chatId, generation, position: "0" }]).response;
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "source_unauthorized", chatId });
		expect(upstream.list).not.toHaveBeenCalled();
	});
	it("attributes SSE checkpoint validation errors to the failing chat", async () => {
		const chatId = await addChat(1);
		upstream.tail.mockResolvedValue({ tail: { seqNum: 0 } });
		const events = await initial(subscribe([{ chatId, generation, position: "1" }]));
		expect(events.at(-1)).toMatchObject({ type: "error", code: "source_rewound", retryable: false, chatId });
	});
	it.each([
		"runtime",
		"host",
		"capability",
		"binding",
	])("rejects %s revocation during initialization", async (change) => {
		await addChat(1);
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
		const events = await initial(subscribe());
		expect(events).toHaveLength(2);
		expect(events[1]).toMatchObject({ type: "error", retryable: false });
	});
	it("closes an idle subscription at token expiry and requests a resumable reconnect", async () => {
		const events = await initial(subscribe([], capabilities, (Date.now() + 100) / 1000), true);
		expect(events.at(-1)).toMatchObject({ type: "error", code: "delivery_reconnect", retryable: true });
	});
	it("removes the polling and separate preflight routes", async () => {
		for (const path of ["session", "sources", "poll"])
			expect((await app().request(`/delivery/${path}`)).status).toBe(404);
	});
});
