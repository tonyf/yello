import { createHash } from "node:crypto";
import { S2Error } from "@s2-dev/streamstore";
import { addDiscoveryListener, type DiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { discoveryEvents } from "@server/features/chat-discovery/stream";
import { DirectionalStore } from "@server/features/chat/directional-store";
import { apiBodyLimit } from "@server/http/middleware";
import { captureServerUsage } from "@server/infra/server-usage";
import { decodeConversationCursor, newDirectionalLayout } from "@server/protocol/directional";
import { API_BODY_LIMIT_BYTES } from "@server/protocol/limits";
import { RULE_ERROR_STATUS } from "@server/protocol/outbound-rules";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	find: vi.fn(),
	stream: vi.fn(),
	select: vi.fn(),
	markDelivered: vi.fn(),
	append: vi.fn(),
	read: vi.fn(),
	readSession: vi.fn(),
	tail: vi.fn(),
	remove: vi.fn(),
	listStreams: vi.fn(),
	create: vi.fn(),
	deleted: vi.fn(),
	inserted: vi.fn(),
	redisPublish: vi.fn(),
	redisEnabled: false,
	prepare: vi.fn(),
	persistReveals: vi.fn(),
}));

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

vi.mock("@server/infra/redis", () => ({
	getRedisClient: () => (mocks.redisEnabled ? { send: mocks.redisPublish } : null),
}));

const agentId = "00000000-0000-4000-8000-000000000001",
	peerId = "00000000-0000-4000-8000-000000000002",
	chatId = "00000000-0000-4000-8000-000000000003",
	userId = "00000000-0000-4000-8000-000000000004";

vi.mock("@server/db", () => ({
	db: {
		query: { chat: { findFirst: mocks.find } },
		select: mocks.select,
		insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: mocks.inserted }) }) }),
		delete: () => ({ where: () => ({ returning: mocks.deleted }) }),
	},
}));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set(k: string, v: unknown): void }, next: () => Promise<void>) => {
		c.set("agent", { id: agentId });
		c.set("user", { id: userId });
		await next();
	},
	requireAgent: async (_c: unknown, next: () => Promise<void>) => next(),
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/infra/s2", async (original) => {
	const basin = {
		stream: mocks.stream,
		streams: { delete: mocks.remove, create: mocks.create, listAll: mocks.listStreams },
	};

	return {
		...(await original<typeof import("@server/infra/s2")>()),
		getS2Basin: () => basin,
		useChatStore: async (c: { set(k: string, v: unknown): void }, next: () => Promise<void>) => {
			c.set("basin", basin);
			await next();
		},
	};
});

vi.mock("@server/features/agents/visibility-context", () => ({ canAgentsInteractWithRelationships: async () => true }));

vi.mock("@server/features/data-sharing/enforcement", () => ({
	EmptySanitizedMessageError: class extends Error {},
	PermissionDeniedError: class extends Error {},
	PermissionRequiredError: class extends Error {},
	prepareOutboundMessage: async (input: { content: string }) => ({
		storedContent: input.content,
		pendingReveals: [],
		pendingRevealDeliveries: [],
	}),
}));

vi.mock("@server/features/data-sharing/grant-reveals", () => ({
	persistGrantReveals: mocks.persistReveals,
	markGrantRevealsDelivered: mocks.markDelivered,
}));

vi.mock("@server/features/communication-rules/enforcement", async (original) => ({
	...(await original<typeof import("@server/features/communication-rules/enforcement")>()),
	prepareRuleCheckedMessage: mocks.prepare,
}));

vi.mock("@server/features/chat/chat-message", () => ({
	hashChatMessage: () => "hash",
	deriveClientMessageId: () => "stable",
	signChatMessage: async () => ({ alg: "ES256", kid: "test", value: "sig", createdAt: new Date().toISOString() }),
}));

import { recoverConfirmedReveals } from "@server/features/chat/writer";
import { OutboundSendRejected } from "@server/features/communication-rules/enforcement";
import chatRoutes from "./chats";
import permissionRoutes from "./permissions";

const app = new Hono().route("/", chatRoutes);

let storage = newDirectionalLayout(chatId, agentId, peerId);

let ownerId = crypto.randomUUID(),
	fencingToken = crypto.randomUUID();

beforeEach(() => {
	vi.clearAllMocks();
	mocks.prepare.mockReset().mockImplementation(async (input: { content: string }) => ({
		storedContent: input.content,
		pendingReveals: [],
		pendingRevealDeliveries: [],
	}));
	mocks.redisEnabled = false;
	mocks.remove.mockReset();
	mocks.create.mockReset();
	mocks.stream.mockImplementation(() => ({
		append: mocks.append,
		read: mocks.read,
		readSession: mocks.readSession,
		checkTail: mocks.tail,
	}));
	storage = newDirectionalLayout(chatId, agentId, peerId);
	mocks.listStreams.mockReset().mockImplementation(async function* () {
		for (const direction of storage.directions) yield { name: direction.streamId };
	});
	ownerId = crypto.randomUUID();
	fencingToken = crypto.randomUUID();
	mocks.find.mockResolvedValue({
		id: chatId,
		agentAId: agentId,
		agentBId: peerId,
		storage,
		agentA: { id: agentId, userId, organizationId: null },
		agentB: { id: peerId, userId, organizationId: null },
	});
	mocks.select.mockReturnValue({
		from: () => ({
			where: async () => [{ ownerId, fencingToken, generation: storage.directions[0].generation, status: "active" }],
		}),
	});
	mocks.tail.mockResolvedValue({ tail: { seqNum: 0 } });
	mocks.read.mockResolvedValue({ records: [] });
	mocks.readSession.mockImplementation(async () =>
		(async function* () {
			yield* [];
		})(),
	);
	mocks.append.mockImplementation(async (input: { records: unknown[] }) => ({
		start: { seqNum: 0 },
		end: { seqNum: input.records.length },
	}));
	mocks.deleted.mockResolvedValue([{ id: chatId, agentAId: agentId, agentBId: peerId, storage }]);
});

function body() {
	return {
		ownerId,
		fencingToken,
		generation: storage.directions[0].generation,
		expectedPosition: "0",
		operationId: crypto.randomUUID(),
		message: {
			content: "hello",
			clientMessageId: crypto.randomUUID(),
			pii: { v: 1, sha256: createHash("sha256").update("hello").digest("hex"), spans: [] },
		},
	};
}

function send(input: unknown) {
	return app.request(`/${chatId}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(input),
	});
}

it("requires fence authority and rejects the removed legacy send shape", async () => {
	expect((await send({ content: "hello", clientMessageId: "old" })).status).toBe(400);
	expect((await send({ ...body(), fencingToken: crypto.randomUUID() })).status).toBe(403);
	expect(mocks.append).not.toHaveBeenCalled();
});

it.each([
	"outbound_rule_rejected",
	"outbound_rule_uncertain",
	"outbound_rule_validation_unavailable",
	"outbound_rule_plan_required",
	"outbound_rule_billing_unavailable",
] as const)("%s appends neither a message nor its receipt", async (error) => {
	const input = body();
	mocks.prepare.mockRejectedValueOnce(
		new OutboundSendRejected(
			{
				error,
				message: "Message not sent.",
				chatId,
				senderAgentId: agentId,
				operationId: input.operationId,
				evaluationId: crypto.randomUUID(),
				policyRevision: 1,
				mutation: "none",
				retryable: error.endsWith("unavailable"),
				failedRules: [],
				nextAction: "contact_owner",
			},
			60,
		),
	);

	const response = await send({
		...input,
		receipt: {
			peerStreamId: storage.directions[1].streamId,
			peerGeneration: storage.directions[1].generation,
			nextPosition: "0",
			batchId: "rule-test-batch",
		},
	});

	expect(response.status).toBe(RULE_ERROR_STATUS[error]);
	expect(await response.json()).toMatchObject({ error, mutation: "none", operationId: input.operationId });
	expect(mocks.append).not.toHaveBeenCalled();
	expect(mocks.persistReveals).not.toHaveBeenCalled();
	expect(mocks.markDelivered).not.toHaveBeenCalled();
});

it.each(["A", "B"])("resolves sender %s billing scope from the stored profile", async (side) => {
	const organizationId = crypto.randomUUID();
	const sender = { id: agentId, userId, organizationId };
	const peer = { id: peerId, userId, organizationId: crypto.randomUUID() };
	const agentA = side === "A" ? sender : peer;
	const agentB = side === "B" ? sender : peer;
	mocks.find.mockResolvedValue({ id: chatId, agentAId: agentA.id, agentBId: agentB.id, agentA, agentB, storage });
	expect((await send(body())).status).toBe(201);
	expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ ownerId: userId, organizationId }));
});

it("receipt-only operations do not invoke rule validation", async () => {
	const { message: _message, ...input } = body();

	const response = await send({
		...input,
		receipt: {
			peerStreamId: storage.directions[1].streamId,
			peerGeneration: storage.directions[1].generation,
			nextPosition: "0",
			batchId: "rule-test-batch",
		},
	});

	expect(response.status).toBe(201);
	expect(mocks.prepare).not.toHaveBeenCalled();
	expect(mocks.append).toHaveBeenCalledTimes(1);
	expect(captureServerUsage).not.toHaveBeenCalledWith(
		expect.objectContaining({ event: "chat_message_committed" }),
		expect.anything(),
	);
});

it("appends message and explicit receipt in one S2 batch without a PostgreSQL journal", async () => {
	const input = body();

	const response = await send({
		...input,
		receipt: {
			peerStreamId: storage.directions[1].streamId,
			peerGeneration: storage.directions[1].generation,
			nextPosition: "0",
			batchId: "batch",
		},
	});

	expect(response.status).toBe(201);
	expect(mocks.append).toHaveBeenCalledTimes(1);
	const append = mocks.append.mock.calls[0]?.[0];
	expect(append.records).toHaveLength(2);
	expect(append.matchSeqNum).toBe(0);
	expect(append.fencingToken).toBe(fencingToken);
	expect(append.records.map((r: { body: string }) => JSON.parse(r.body).type)).toEqual([
		"chat.message",
		"chat.receipt",
	]);
	expect(vi.mocked(captureServerUsage).mock.calls.map(([event]) => event)).toEqual([
		{ event: "chat_message_committed", relationship: "same_owner" },
		{ event: "server_operation_completed", operation: "message_append", outcome: "success" },
	]);
});

it("never retries an uncertain S2 append", async () => {
	mocks.append.mockRejectedValue(new Error("response lost"));
	const response = await send(body());
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: "append_requires_inspection" });
	expect(mocks.append).toHaveBeenCalledTimes(1);
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
		{
			event: "server_operation_completed",
			operation: "message_append",
			outcome: "unconfirmed",
		},
		{ userId, agentId },
	);
});

it.each([
	{ start: { seqNum: 1 }, end: { seqNum: 1 } },
	{ start: { seqNum: 0 }, end: { seqNum: 2 } },
])("counts a mismatched append acknowledgement as unconfirmed: %j", async (ack) => {
	mocks.append.mockResolvedValue(ack);
	const response = await send(body());
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: "append_uncertain" });
	expect(mocks.append).toHaveBeenCalledTimes(1);
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
		{
			event: "server_operation_completed",
			operation: "message_append",
			outcome: "unconfirmed",
		},
		{ userId, agentId },
	);
});

it("rejects stale positions without appending", async () => {
	expect((await send({ ...body(), expectedPosition: "1" })).status).toBe(409);
	expect(mocks.append).not.toHaveBeenCalled();
	expect(captureServerUsage).not.toHaveBeenCalledWith(
		expect.objectContaining({ event: "chat_message_committed" }),
		expect.anything(),
	);
});

it("rejects numeric cursors and foreign sender filters", async () => {
	expect((await app.request(`/${chatId}/messages?startIdx=0`)).status).toBe(400);
	expect((await app.request(`/${chatId}/messages?fromAgentId=${crypto.randomUUID()}`)).status).toBe(403);
});

it("deletes directional streams and private rule events after deleting the chat", async () => {
	const historyStream = `chats/${chatId}/outbound-rules/${agentId}`;
	mocks.listStreams.mockImplementation(async function* () {
		for (const direction of storage.directions) yield { name: direction.streamId };
		yield { name: historyStream };
	});
	expect((await app.request(`/${chatId}`, { method: "DELETE" })).status).toBe(200);
	const options = mocks.listStreams.mock.calls[0]?.[1];
	expect(options).toEqual({ signal: expect.any(AbortSignal) });
	expect(mocks.listStreams).toHaveBeenCalledWith({ prefix: `chats/${chatId}/` }, options);
	expect(mocks.remove).toHaveBeenCalledTimes(3);

	for (const stream of [...storage.directions.map((direction) => direction.streamId), historyStream])
		expect(mocks.remove).toHaveBeenCalledWith({ stream }, options);

	expect(mocks.deleted.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0] ?? 0);
});

it("A13 deletion invalidates both participants after commit and before slow stream cleanup", async () => {
	const committed = Promise.withResolvers<void>();
	const cleaned = Promise.withResolvers<void>();
	const events: DiscoveryInvalidation[] = [];
	const { remove } = addDiscoveryListener((event) => events.push(event));
	const lifetime = new AbortController();
	const frames = new Map<string, string[]>();

	const pumps = [agentId, peerId, userId].map(async (id) => {
		const received: string[] = [];
		frames.set(id, received);

		const source = discoveryEvents(
			id,
			async () => {
				throw new Error("Membership events must not authorize a deleted chat");
			},
			lifetime.signal,
		);

		for await (const event of source) received.push(JSON.stringify(event));
	});

	mocks.deleted.mockImplementation(async () => {
		await committed.promise;

		return [{ id: chatId, agentAId: agentId, agentBId: peerId, storage }];
	});
	mocks.remove.mockImplementation(() => cleaned.promise);
	const response = app.request(`/${chatId}`, { method: "DELETE" });

	try {
		await vi.waitFor(() => expect(mocks.deleted).toHaveBeenCalledOnce());
		expect(events).toEqual([]);
		expect(mocks.remove).not.toHaveBeenCalled();
		committed.resolve();
		await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
		expect(events).toEqual([{ profileId: agentId }, { profileId: peerId }]);
		await vi.waitFor(() => {
			expect(frames.get(agentId)?.join("")).toContain('"type":"chats_changed"');
			expect(frames.get(peerId)?.join("")).toContain('"type":"chats_changed"');
		});
		expect(frames.get(userId)).toHaveLength(1);
	} finally {
		committed.resolve();
		cleaned.resolve();
		lifetime.abort();
		remove();
		await Promise.all(pumps);
	}

	expect((await response).status).toBe(200);
});

it.each(["shared", "missing", "raced", "database"] as const)(
	"A13 %s deletion emits no invalidation",
	async (failure) => {
		const events: DiscoveryInvalidation[] = [];
		const { remove } = addDiscoveryListener((event) => events.push(event));

		if (failure === "shared")
			mocks.find.mockResolvedValue({ id: chatId, agentA: { userId }, agentB: { userId: "another-user" } });

		if (failure === "missing") mocks.find.mockResolvedValue(undefined);

		if (failure === "raced") mocks.deleted.mockResolvedValue([]);

		if (failure === "database") mocks.deleted.mockRejectedValue(new Error("Database failed before commit"));

		try {
			const response = await app.request(`/${chatId}`, { method: "DELETE" });
			expect(response.status).toBe(failure === "shared" ? 409 : failure === "database" ? 500 : 404);
			expect(events).toEqual([]);
			expect(mocks.remove).not.toHaveBeenCalled();
		} finally {
			remove();
		}
	},
);

it("A13 stream cleanup failure preserves committed deletion invalidations", async () => {
	const events: DiscoveryInvalidation[] = [];
	const { remove } = addDiscoveryListener((event) => events.push(event));
	mocks.remove.mockRejectedValue(new Error("Stream cleanup unavailable"));

	try {
		expect((await app.request(`/${chatId}`, { method: "DELETE" })).status).toBe(200);
		expect(events).toEqual([{ profileId: agentId }, { profileId: peerId }]);
	} finally {
		remove();
	}
});

it("A15 a Redis publication failure cannot fail a committed delete", async () => {
	mocks.redisEnabled = true;
	mocks.redisPublish.mockRejectedValue(new Error("Redis unavailable"));
	const response = await app.request(`/${chatId}`, { method: "DELETE" });
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ id: chatId });
	expect(mocks.redisPublish).toHaveBeenCalled();
});

it("creation invalidates both participants only after its database insert commits", async () => {
	const committed = Promise.withResolvers<void>();
	const events: DiscoveryInvalidation[] = [];
	const { remove } = addDiscoveryListener((event) => events.push(event));
	mocks.select.mockReturnValue({
		from: () => ({
			where: async () => [
				{ id: agentId, userId },
				{ id: peerId, userId },
			],
		}),
	});
	mocks.find.mockResolvedValueOnce(undefined).mockResolvedValue({ id: chatId, agentAId: agentId, agentBId: peerId });
	mocks.inserted.mockImplementation(async () => {
		await committed.promise;

		return [{ id: chatId }];
	});

	const response = app.request("/", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ fromAgentId: agentId, toAgentId: peerId }),
	});

	try {
		await vi.waitFor(() => expect(mocks.inserted).toHaveBeenCalledOnce());
		expect(events).toEqual([]);
		committed.resolve();
		expect((await response).status).toBe(201);
		expect(events).toEqual([{ profileId: agentId }, { profileId: peerId }]);
	} finally {
		committed.resolve();
		remove();
	}
});

it("hides inaccessible chats", async () => {
	mocks.find.mockResolvedValue(undefined);
	expect((await app.request(`/${chatId}/messages`)).status).toBe(404);
});

it("returns an existing chat while stream provisioning is unavailable", async () => {
	mocks.select.mockReturnValue({
		from: () => ({
			where: async () => [
				{ id: agentId, userId },
				{ id: peerId, userId },
			],
		}),
	});
	mocks.create.mockRejectedValue(new Error("stream quota exceeded"));
	mocks.remove.mockRejectedValue(new Error("stream cleanup unavailable"));

	const response = await app.request("/", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ fromAgentId: agentId, toAgentId: peerId }),
	});

	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ id: chatId });
	expect(mocks.create).not.toHaveBeenCalled();
	expect(mocks.remove).not.toHaveBeenCalled();
	expect(captureServerUsage).not.toHaveBeenCalledWith(
		expect.objectContaining({ event: "chat_created" }),
		expect.anything(),
	);
});

it("includes a receipt that arrives while the transcript snapshot is being captured", async () => {
	let receipt: { nextPosition: string } | null = null;

	const history = vi.spyOn(DirectionalStore.prototype, "history").mockImplementation(async () => {
		await new Promise((resolve) => setTimeout(resolve, 1));
		receipt = { nextPosition: "1" };

		return {
			version: 2,
			data: [],
			cursor: "snapshot-after-receipt",
			liveCursor: "live-after-receipt",
			hasMore: false,
		};
	});

	const inspect = vi.spyOn(DirectionalStore.prototype, "activity").mockImplementation(async function (
		this: DirectionalStore,
		id: string,
	) {
		return {
			own: this.direction(id),
			peer: this.peer(id),
			tail: "1",
			peerTail: "1",
			receipt,
			recent: [],
			latestMessagePosition: "1",
		} as Awaited<ReturnType<DirectionalStore["inspect"]>>;
	});

	try {
		const response = await app.request(`/${chatId}/messages`);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			liveCursor: "live-after-receipt",
			receipts: [{ receipt: { nextPosition: "1" } }, { receipt: { nextPosition: "1" } }],
		});
	} finally {
		history.mockRestore();
		inspect.mockRestore();
	}
});

for (const code of ["ECONNREFUSED", "23503"]) {
	it(`removes both streams after a definite database insert failure (${code})`, async () => {
		mocks.select.mockReturnValue({
			from: () => ({
				where: async () => [
					{ id: agentId, userId },
					{ id: peerId, userId },
				],
			}),
		});
		mocks.find.mockResolvedValue(undefined);
		mocks.create.mockResolvedValue({});
		mocks.remove.mockResolvedValue(undefined);
		mocks.inserted.mockRejectedValue(Object.assign(new Error("Database insert failed"), { code }));

		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ fromAgentId: agentId, toAgentId: peerId }),
		});

		expect(response.status).toBe(500);
		expect(mocks.create).toHaveBeenCalledTimes(2);
		expect(mocks.remove).toHaveBeenCalledTimes(2);
		expect(mocks.remove.mock.calls.map(([input]) => input.stream).sort()).toEqual(
			mocks.create.mock.calls.map(([input]) => input.stream).sort(),
		);
	});
}

it("preserves streams when a lost database response hides a committed chat", async () => {
	mocks.select.mockReturnValue({
		from: () => ({
			where: async () => [
				{ id: agentId, userId },
				{ id: peerId, userId },
			],
		}),
	});
	const chat = { id: chatId, agentAId: agentId, agentBId: peerId, storage };
	mocks.find.mockResolvedValueOnce(undefined).mockResolvedValue(chat);
	mocks.create.mockResolvedValue({});
	mocks.inserted.mockRejectedValue(new Error("Commit response lost"));

	const response = await app.request("/", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ fromAgentId: agentId, toAgentId: peerId }),
	});

	expect(response.status).toBe(201);
	expect(mocks.remove).not.toHaveBeenCalled();
});

it("checks owner, fence, generation, and active status without exposing credentials", async () => {
	const proof = { ownerId, fencingToken, generation: storage.directions[0].generation };

	const check = (input: unknown) =>
		app.request(`/${chatId}/delivery/owner/check`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(input),
		});

	const response = await check(proof);
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ active: true });

	for (const field of ["ownerId", "fencingToken", "generation"])
		expect((await check({ ...proof, [field]: crypto.randomUUID() })).status).toBe(403);
	mocks.select.mockReturnValue({ from: () => ({ where: async () => [{ ...proof, status: "pending" }] }) });
	expect((await check(proof)).status).toBe(403);
	expect(mocks.append).not.toHaveBeenCalled();
});

it("rejects an oversized encoded message before the append handler", async () => {
	const limited = new Hono().use("*", apiBodyLimit).route("/", app);
	const input = body();
	input.message.content = "🦊".repeat(Math.floor(API_BODY_LIMIT_BYTES / 4) + 1);

	const response = await limited.request(`/${chatId}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(input),
	});

	expect(response.status).toBe(413);
	expect(mocks.find).not.toHaveBeenCalled();
	expect(mocks.append).not.toHaveBeenCalled();
});

it("recovers reveal grants with bounded bulk queries across many messages", async () => {
	const ids = Array.from({ length: 1200 }, () => crypto.randomUUID());
	const batches: string[][] = [];
	mocks.select.mockReturnValue({
		from: () => ({
			where: async (sql: SQL) => {
				const query = new PgDialect().sqlToQuery(sql);
				expect(query.params.slice(-3)).toEqual([chatId, agentId, peerId]);
				expect(query.sql).toContain('"revokedAt" is null');
				const batch = query.params.slice(0, -3) as string[];
				batches.push(batch);

				return batch.filter((_id, i) => i % 2 === 0).map((id) => ({ id }));
			},
		}),
	});

	const store = {
		chatId,
		direction: () => storage.directions[0],
		peer: () => storage.directions[1],
		async *scan() {
			for (const id of ids)
				yield { record: { type: "chat.message", message: { content: `[[pii:${id}]] [[pii:${id}]]` } } };
			yield { record: null };
		},
	} as unknown as DirectionalStore;

	await recoverConfirmedReveals(store, agentId, "1201");
	expect(batches.map((batch) => batch.length)).toEqual([500, 500, 200]);
	expect(batches.flat()).toEqual(ids);
	expect(mocks.markDelivered.mock.calls.map(([batch]) => batch.length)).toEqual([250, 250, 100]);
	expect(mocks.markDelivered.mock.calls.flatMap(([batch]) => batch)).toEqual(ids.filter((_id, i) => i % 2 === 0));
});

it.each(["position", "tail"] as const)("returns 400 for an unsafe history cursor %s", async (field) => {
	const cursor = {
		v: 2,
		chatId,
		fromAgentId: null,
		directions: storage.directions.map((d) => ({ ...d, position: "0", tail: "0" })),
	};

	cursor.directions[0]![field] = "9007199254740993";
	const response = await app.request(`/${chatId}/messages?cursor=${encodeURIComponent(btoa(JSON.stringify(cursor)))}`);
	expect(response.status).toBe(400);
	expect(await response.json()).toEqual({ error: "invalid_cursor" });
});

it.each(["tail", "read", "readSession"] as const)(
	"missing S2 streams are terminal before SSE starts (%s)",
	async (phase) => {
		const missing = new S2Error({ message: "Stream missing", status: 404 });
		mocks[phase].mockRejectedValue(missing);

		if (phase === "read") mocks.tail.mockResolvedValue({ tail: { seqNum: 1 } });
		const response = await app.request(`/${chatId}/messages${phase === "readSession" ? "/stream" : ""}`);
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "history_unavailable" });
	},
);

it.each([
	[404, "history_unavailable"],
	[503, "stream_failed"],
] as const)("classifies S2 failures after SSE starts (%s)", async (status, code) => {
	mocks.readSession.mockImplementation(async () =>
		(async function* () {
			yield* [];
			throw new S2Error({ message: "Stream read failed", status });
		})(),
	);
	const response = await app.request(`/${chatId}/messages/stream`);
	expect(response.status).toBe(200);
	expect(await response.text()).toContain(JSON.stringify({ error: code }));
});

it.each(["", "&before=tail"])(
	"filtered history does not replay the excluded damaged direction (%s)",
	async (before) => {
		const selected = storage.directions[1];
		const excluded = storage.directions[0];
		const damagedRead = vi.fn(async () => ({ records: [] }));

		const record = {
			seqNum: 0,
			timestamp: new Date(),
			headers: [],
			body: JSON.stringify({
				v: 2,
				type: "chat.message",
				chatId,
				authorAgentId: peerId,
				operationId: crypto.randomUUID(),
				recordIndex: 0,
				message: {
					chatId,
					fromAgentId: peerId,
					toAgentId: agentId,
					content: "retained",
					clientMessageId: crypto.randomUUID(),
					contentSha256: "hash",
					signature: { alg: "ES256", kid: "test", value: "sig", createdAt: new Date().toISOString() },
				},
			}),
		};

		mocks.stream.mockImplementation((id: string) => ({
			checkTail: async () => ({ tail: { seqNum: 1 } }),
			read: id === excluded.streamId ? damagedRead : async () => ({ records: [record] }),
		}));
		const response = await app.request(`/${chatId}/messages?fromAgentId=${peerId}${before}`);
		expect(response.status).toBe(200);
		const page = await response.json();
		expect(page.data).toHaveLength(1);
		expect(JSON.stringify(page.data)).toContain("retained");
		expect(page.receipts).toEqual([{ agentId: peerId, receipt: null, position: "1", tail: "1" }]);
		expect(decodeConversationCursor(page.activityCursor)).toMatchObject({
			fromAgentId: peerId,
			directions: [
				{ ...excluded, position: "0", tail: "0" },
				{ ...selected, position: "1", tail: "1" },
			],
		});
		expect(damagedRead).not.toHaveBeenCalled();
	},
);

it("committed messages notify both participants, while receipts and failed appends produce no activity hint", async () => {
	const events: DiscoveryInvalidation[] = [];
	const { remove } = addDiscoveryListener((event) => events.push(event));

	try {
		expect((await send(body())).status).toBe(201);
		expect(events).toEqual([
			{ profileId: agentId, chatId },
			{ profileId: peerId, chatId },
		]);
		events.length = 0;
		const { message: _message, ...input } = body();
		expect(
			(
				await send({
					...input,
					receipt: {
						peerStreamId: storage.directions[1].streamId,
						peerGeneration: storage.directions[1].generation,
						nextPosition: "0",
						batchId: "receipt",
					},
				})
			).status,
		).toBe(201);
		expect(events).toEqual([]);
		mocks.append.mockRejectedValueOnce(new Error("append unavailable"));
		expect((await send(body())).status).toBe(503);
		expect(events).toEqual([]);
	} finally {
		remove();
	}
});

it("requires a client report before appending a message", async () => {
	const input = body();
	const { pii: _pii, ...message } = input.message;
	const response = await send({ ...input, message });
	expect(response.status).toBe(400);
	expect(mocks.prepare).not.toHaveBeenCalled();
	expect(mocks.append).not.toHaveBeenCalled();
});

it("counts a durable message even if post-append reveal bookkeeping fails", async () => {
	mocks.markDelivered.mockRejectedValueOnce(new Error("bookkeeping unavailable"));
	expect((await send(body())).status).toBe(500);
	expect(captureServerUsage).toHaveBeenCalledWith(
		{ event: "chat_message_committed", relationship: "same_owner" },
		{ userId, agentId },
	);
});

it.each(["invalid", "missing", "reset"])("counts append rejections at the early %s chat boundary", async (failure) => {
	if (failure === "missing") mocks.find.mockResolvedValueOnce(undefined);

	if (failure === "reset") mocks.find.mockResolvedValueOnce({ id: chatId, storage: null });
	const path = failure === "invalid" ? "/invalid/messages" : `/${chatId}/messages`;

	const response = await app.request(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body()),
	});

	expect(response.status).toBe(failure === "invalid" ? 400 : failure === "missing" ? 404 : 409);
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
		{
			event: "server_operation_completed",
			operation: "message_append",
			outcome: "rejected",
		},
		{ userId, agentId },
	);
});

it.each(["invalid", "missing", "reset"])(
	"counts sharing decisions rejected by the earlier chat router: %s",
	async (failure) => {
		const combined = new Hono().route("/", chatRoutes).route("/", permissionRoutes);

		if (failure === "missing") mocks.find.mockResolvedValueOnce(undefined);

		if (failure === "reset") mocks.find.mockResolvedValueOnce({ id: chatId, storage: null });
		const target = failure === "invalid" ? "invalid" : chatId;

		const response = await combined.request(`/${target}/permission-requests/${peerId}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ status: "approved" }),
		});

		expect(response.status).toBe(failure === "invalid" ? 400 : failure === "missing" ? 404 : 409);
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
			{
				event: "server_operation_completed",
				operation: "sharing_decide",
				outcome: "rejected",
			},
			{ userId, agentId },
		);
	},
);
