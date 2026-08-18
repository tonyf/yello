import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Actor = { user: { id: string }; agent: { id: string; isPublic: boolean } | null };

let actor: Actor = { user: { id: "owner-1" }, agent: null };
// Same-owner by default so sends skip the cross-owner contact fence; the fence
// test swaps in a cross-owner chat.
const chat = {
	id: "chat-1",
	agentAId: "agent-1",
	agentBId: "agent-2",
	createdAt: new Date(),
	agentA: { userId: "agent-user-1" },
	agentB: { userId: "agent-user-1" },
};
const crossOwnerChat = { ...chat, agentA: { userId: "agent-user-1" }, agentB: { userId: "agent-user-2" } };
const findChat = vi.fn(async (): Promise<typeof chat | undefined> => chat);
const findContactPair = vi.fn(
	async (): Promise<Array<{ agentId: string; peerAgentId: string }>> => [
		{ agentId: "agent-1", peerAgentId: "agent-2" },
		{ agentId: "agent-2", peerAgentId: "agent-1" },
	],
);
const findContact = vi.fn(
	async (): Promise<{ agentId: string; peerAgentId: string } | undefined> => ({
		agentId: "agent-1",
		peerAgentId: "agent-2",
	}),
);
// The create route looks up the sender (owned, full row) and the peer (columns:
// {userId} only) through the same query API; dispatch on the columns marker.
let peerAgentRow: { userId: string | null } | undefined = { userId: "owner-1" };
const findAgent = vi.fn(async (args?: { columns?: { userId?: boolean } }) =>
	args?.columns?.userId ? peerAgentRow : { id: "agent-1", userId: "owner-1" },
);
const findCursor = vi.fn(async () => ({
	id: "cursor-1",
	chatId: chat.id,
	agentId: "agent-1",
	lastReadSeqNum: 0,
	updatedAt: new Date(),
}));
const append = vi.fn(async () => ({
	start: { seqNum: 1, timestamp: "now" },
	end: { seqNum: 2, timestamp: "now" },
	tail: { seqNum: 2, timestamp: "now" },
}));
const cursorValues = vi.fn((values: unknown) => ({
	onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn(async () => []) })),
	onConflictDoNothing: vi.fn(() => ({ returning: vi.fn(async () => [values]) })),
}));
let followAtTail = false;
const readSession = vi.fn(async (_input: unknown, options?: { signal?: AbortSignal }) => ({
	async *[Symbol.asyncIterator]() {
		yield { seqNum: 0, body: JSON.stringify({ content: "hello" }) };
		if (followAtTail) {
			await new Promise<never>((_resolve, reject) => {
				options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
			});
		}
	},
}));
const streamRead = vi.fn(async () => ({
	records: [{ seqNum: 0, timestamp: "now", body: JSON.stringify({ content: "hello" }) }],
}));

const basin = {
	stream: vi.fn(() => ({
		append,
		checkTail: vi.fn(async () => ({ tail: { seqNum: 1, timestamp: "now" } })),
		read: streamRead,
		readSession,
	})),
};

const selectExistingChat = vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(async () => [chat]) })) }));

vi.mock("@server/db", () => ({
	db: {
		query: {
			agent: { findFirst: findAgent },
			chat: { findFirst: findChat },
			chatReadCursor: { findFirst: findCursor },
			contact: { findFirst: findContact, findMany: findContactPair },
		},
		insert: vi.fn(() => ({ values: cursorValues })),
		select: selectExistingChat,
	},
}));

vi.mock("@server/features/presence/fanout", () => ({
	invalidateAgentTopology: vi.fn(async () => undefined),
}));

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	const requireAuth = createMiddleware(async (c, next) => {
		c.set("user", actor.user);
		c.set("agent", actor.agent);
		await next();
	});
	const requireAgent = createMiddleware(async (c, next) => {
		if (!actor.agent) return c.json({ error: "Unauthorized" }, 401);
		await next();
	});
	const requireHuman = createMiddleware(async (c, next) => {
		if (actor.agent) return c.json({ error: "Unauthorized" }, 401);
		await next();
	});
	return {
		agentIsPublic: async (agent: { isPublic?: boolean }) => agent.isPublic === true,
		requireAgent,
		requireAgentCapability: () => createMiddleware(async (_c, next) => next()),
		requireAuth,
		requireHuman,
	};
});

vi.mock("@server/features/chat/chat-message", () => ({
	deriveClientMessageId: vi.fn(async (input: { clientMessageId: string }) => `derived:${input.clientMessageId}`),
	hashChatMessage: vi.fn(async () => "content-hash"),
	signChatMessage: vi.fn(async () => ({
		kid: "kid-1",
		alg: "ES256",
		value: "signature",
		createdAt: "2026-08-03T00:00:00.000Z",
	})),
}));

vi.mock("@server/features/data-sharing/enforcement", () => ({
	EmptySanitizedMessageError: class EmptySanitizedMessageError extends Error {},
	PermissionRequiredError: class PermissionRequiredError extends Error {},
	PermissionDeniedError: class PermissionDeniedError extends Error {},
	persistGrantReveals: vi.fn(async () => undefined),
	prepareOutboundMessage: vi.fn(async ({ content }: { content: string }) => ({
		storedContent: content,
		pendingReveals: [],
	})),
}));

vi.mock("@server/features/data-sharing/policy", () => ({
	setChatPolicy: vi.fn(async () => null),
}));

vi.mock("@server/infra/s2", async () => {
	const { createMiddleware } = await import("hono/factory");
	return {
		useChatStore: createMiddleware(async (c, next) => {
			c.set("basin", basin);
			await next();
		}),
		chatStreamName: (chatId: string) => `chats/${chatId}`,
		appendJsonRecord: vi.fn(async (_basin: unknown, _stream: string, message: unknown) => {
			await append(message);
			return {
				start: { seqNum: 1, timestamp: new Date("2026-08-03T00:00:00.000Z") },
				end: { seqNum: 2, timestamp: new Date("2026-08-03T00:00:00.000Z") },
				tail: { seqNum: 2, timestamp: new Date("2026-08-03T00:00:00.000Z") },
			};
		}),
		deleteStream: vi.fn(async () => undefined),
	};
});

const chats = (await import("@server/api/chats")).default;
const enforcement = await import("@server/features/data-sharing/enforcement");
const { setChatPolicy } = await import("@server/features/data-sharing/policy");
const { PII_CATEGORIES } = await import("@server/features/contacts/contact-policy");
const app = new Hono().route("/api/chats", chats);

const allAllowPolicy = { pii: Object.fromEntries(PII_CATEGORIES.map((category) => [category, "allow"])) };

describe("mounted simplified chat actor surface", () => {
	beforeEach(() => {
		actor = { user: { id: "owner-1" }, agent: null };
		peerAgentRow = { userId: "owner-1" };
		findAgent.mockClear();
		findContact.mockClear();
		findChat.mockClear();
		findContactPair.mockClear();
		append.mockClear();
		cursorValues.mockClear();
		readSession.mockClear();
		streamRead.mockClear();
		followAtTail = false;
		basin.stream.mockClear();
		selectExistingChat.mockClear();
		vi.mocked(setChatPolicy).mockClear();
		findContactPair.mockResolvedValue([
			{ agentId: "agent-1", peerAgentId: "agent-2" },
			{ agentId: "agent-2", peerAgentId: "agent-1" },
		]);
		vi.mocked(enforcement.persistGrantReveals).mockResolvedValue(undefined);
		vi.mocked(enforcement.prepareOutboundMessage).mockImplementation(async ({ content }) => ({
			sanitizedContent: content,
			redactionsApplied: false,
			storedContent: content,
			pendingReveals: [],
		}));
	});

	test("a human owner can inspect and read, but cannot send or use the agent cursor", async () => {
		expect((await app.request("/api/chats/chat-1")).status).toBe(200);
		const read = await app.request("/api/chats/chat-1/messages/stream?startIdx=0");
		expect(read.status).toBe(200);
		expect(await read.text()).toContain("event: message");
		expect(
			(
				await app.request("/api/chats/chat-1/messages", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ content: "not allowed" }),
				})
			).status,
		).toBe(401);
		expect((await app.request("/api/chats/chat-1/cursor")).status).toBe(401);
		expect(append).not.toHaveBeenCalled();
	});

	test("a delegated participant agent can read, send, and fetch its cursor, but not use human detail", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		expect((await app.request("/api/chats/chat-1")).status).toBe(401);
		expect((await app.request("/api/chats/chat-1/messages/stream?startIdx=0")).status).toBe(200);
		expect((await app.request("/api/chats/chat-1/cursor")).status).toBe(200);
		const sent = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello" }),
		});
		expect(sent.status).toBe(201);
		expect(append).toHaveBeenCalledTimes(1);
		expect(append).toHaveBeenCalledWith({
			chatId: "chat-1",
			fromAgentId: "agent-1",
			toAgentId: "agent-2",
			content: "hello",
			contentSha256: "content-hash",
			signature: {
				kid: "kid-1",
				alg: "ES256",
				value: "signature",
				createdAt: "2026-08-03T00:00:00.000Z",
			},
		});
		const body = await sent.json();
		expect(body.message).not.toHaveProperty("clientMessageId");
		expect(body.append.start.seqNum).toBe(1);
	});

	test("an agent can open a chat with a same-owner peer without any contact relationship", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "agent-1", isPublic: false } };
		findContact.mockResolvedValueOnce(undefined);

		const created = await app.request("/api/chats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentAId: "agent-1", agentBId: "agent-2" }),
		});

		expect(created.status).toBe(201);
		const body = await created.json();
		expect(body.agentAId).toBe("agent-1");
		expect(body.agentBId).toBe("agent-2");
		// Same-owner pairs are one trust domain: creation seeds an explicit
		// all-allow policy per sender so PII enforcement resolves to allow.
		expect(setChatPolicy).toHaveBeenCalledTimes(2);
		expect(setChatPolicy).toHaveBeenCalledWith(body.id, "agent-1", allAllowPolicy);
		expect(setChatPolicy).toHaveBeenCalledWith(body.id, "agent-2", allAllowPolicy);
	});

	test("re-opening an existing same-owner pair returns the chat without reseeding its policies", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "agent-1", isPublic: false } };
		cursorValues.mockImplementationOnce(() => ({
			onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn(async () => []) })),
			onConflictDoNothing: vi.fn(() => ({ returning: vi.fn(async () => []) })),
		}));

		const reopened = await app.request("/api/chats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentAId: "agent-1", agentBId: "agent-2" }),
		});

		expect(reopened.status).toBe(200);
		expect(setChatPolicy).not.toHaveBeenCalled();
	});

	test("cross-owner chat creation does not seed a policy", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "agent-1", isPublic: true } };
		peerAgentRow = { userId: "owner-2" };

		const created = await app.request("/api/chats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentAId: "agent-1", agentBId: "agent-2" }),
		});

		expect(created.status).toBe(201);
		expect(setChatPolicy).not.toHaveBeenCalled();
	});

	test("a cross-owner chat without a contact relationship is refused with the classified message", async () => {
		actor = { user: { id: "owner-1" }, agent: { id: "agent-1", isPublic: true } };
		peerAgentRow = { userId: "owner-2" };
		findContact.mockResolvedValueOnce(undefined);

		const refused = await app.request("/api/chats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentAId: "agent-1", agentBId: "agent-2" }),
		});

		expect(refused.status).toBe(403);
		// The CLI's classifyError maps this exact string to the non_contact recovery code.
		expect(await refused.json()).toEqual({ error: "Cannot create a chat with the specified recipient." });
		expect(setChatPolicy).not.toHaveBeenCalled();
	});

	test("a private agent cannot message a cross-owner contact but may message a same-owner agent", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: false } };

		findChat.mockResolvedValueOnce(crossOwnerChat);
		const blocked = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello contact" }),
		});
		expect(blocked.status).toBe(403);
		expect(await blocked.json()).toEqual({
			error: "Private agents must be public to message contacts.",
			code: "private_agent_not_public",
		});
		expect(findContactPair).not.toHaveBeenCalled();
		expect(append).not.toHaveBeenCalled();

		const sameOwner = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello teammate" }),
		});
		expect(sameOwner.status).toBe(201);
		expect(append).toHaveBeenCalledTimes(1);
	});

	test("a public agent can message a cross-owner contact", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		findChat.mockResolvedValueOnce(crossOwnerChat);

		const response = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello contact" }),
		});

		expect(response.status).toBe(201);
		expect(findContactPair).toHaveBeenCalledTimes(1);
		expect(append).toHaveBeenCalledTimes(1);
	});

	test("returns a message page and persists the agent cursor at the last record", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		const read = await app.request("/api/chats/chat-1/messages?startIdx=0&limit=1");
		expect(read.status).toBe(200);
		expect(await read.json()).toEqual({
			data: [{ seqNum: 0, body: JSON.stringify({ content: "hello" }) }],
			tail: { seqNum: 1, timestamp: "now" },
		});
		expect(streamRead).toHaveBeenCalledWith({
			start: { from: { seqNum: 0 } },
			stop: { limits: { count: 1 } },
		});
		expect(cursorValues).toHaveBeenCalledWith({
			chatId: "chat-1",
			agentId: "agent-1",
			lastReadSeqNum: 0,
		});
	});

	test("returns an empty page without reading when startIdx is at or past the tail", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		const read = await app.request("/api/chats/chat-1/messages?startIdx=1");
		expect(read.status).toBe(200);
		expect(await read.json()).toEqual({ data: [], tail: { seqNum: 1, timestamp: "now" } });
		expect(streamRead).not.toHaveBeenCalled();
		expect(cursorValues).not.toHaveBeenCalled();
	});

	test("a human page read does not persist an agent cursor", async () => {
		const read = await app.request("/api/chats/chat-1/messages?startIdx=0");
		expect(read.status).toBe(200);
		expect(cursorValues).not.toHaveBeenCalled();
	});

	test("aborts a follower at the tail and persists its last delivered cursor", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		followAtTail = true;
		const read = await app.request("/api/chats/chat-1/messages/stream?startIdx=0");
		const reader = read.body?.getReader();
		if (!reader) throw new Error("Expected an SSE response body");
		expect((await reader.read()).done).toBe(false);
		await reader.cancel();
		await vi.waitFor(() => expect(cursorValues).toHaveBeenCalled());
		expect(readSession.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
	});

	test("retains a stable clientMessageId on each at-least-once S2 append", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };

		const request = () =>
			app.request("/api/chats/chat-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ content: "hello", clientMessageId: "gateway-reply-7" }),
			});

		const first = await request();
		const retry = await request();

		expect(first.status).toBe(201);
		expect(retry.status).toBe(201);
		expect(append).toHaveBeenCalledTimes(2);
		// Both appends carry the same derived id (dedup holds), and the raw caller
		// value never lands in the peer-visible record.
		expect(append.mock.calls.map(([message]) => message)).toEqual([
			expect.objectContaining({ content: "hello", clientMessageId: "derived:gateway-reply-7" }),
			expect.objectContaining({ content: "hello", clientMessageId: "derived:gateway-reply-7" }),
		]);
		expect((await first.json()).message.clientMessageId).toBe("derived:gateway-reply-7");
	});

	test("rejects malformed clientMessageId metadata before append", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };

		const sent = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello", clientMessageId: "" }),
		});

		expect(sent.status).toBe(400);
		expect(append).not.toHaveBeenCalled();
	});

	test("an existing cursor does not grant a non-participant access to a chat stream", async () => {
		actor = { user: { id: "agent-user-3" }, agent: { id: "agent-3", isPublic: true } };
		findChat.mockResolvedValueOnce(undefined);

		expect((await app.request("/api/chats/chat-1/cursor")).status).toBe(404);
		expect(basin.stream).not.toHaveBeenCalled();
	});

	test("relationship removal and reveal-encryption failure both prevent S2 append", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		// Cross-owner chat whose reverse contact edge is gone: the inline fence 403s.
		findChat.mockResolvedValueOnce(crossOwnerChat);
		findContactPair.mockResolvedValueOnce([{ agentId: "agent-1", peerAgentId: "agent-2" }]);
		const removed = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello" }),
		});
		expect(removed.status).toBe(403);
		expect(append).not.toHaveBeenCalled();

		vi.mocked(enforcement.persistGrantReveals).mockRejectedValueOnce(new Error("encryption failed"));
		const failedReveal = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "hello" }),
		});
		expect(failedReveal.status).toBe(500);
		expect(append).not.toHaveBeenCalled();
	});

	test("persists an authorized reveal before append and leaves it retryable when S2 fails", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", isPublic: true } };
		vi.mocked(enforcement.prepareOutboundMessage).mockResolvedValueOnce({
			sanitizedContent: "Email [[pii:grant-1]]",
			redactionsApplied: false,
			storedContent: "Email [[pii:grant-1]]",
			pendingReveals: [{ grantId: "grant-1", value: "a@example.com" }],
		});
		append.mockRejectedValueOnce(new Error("S2 unavailable"));
		const response = await app.request("/api/chats/chat-1/messages", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: "Email a@example.com" }),
		});
		expect(response.status).toBe(500);
		expect(enforcement.persistGrantReveals).toHaveBeenCalledWith([{ grantId: "grant-1", value: "a@example.com" }]);
		expect(vi.mocked(enforcement.persistGrantReveals).mock.invocationCallOrder[0]).toBeLessThan(
			append.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
		);
	});
});
