import type { PresenceAdapter, PresenceSessionRecord } from "@server/features/chat/presence";
import { resetRateLimitMemory } from "@server/infra/rate-limit";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let currentUser: { id: string; role?: string } = { id: "human-1", role: "user" };
let currentAgentSession: unknown = null;
let capabilityAllowed = (_capability: string, _context?: unknown) => true;
let dbResults: unknown[][] = [];
let dbResultIndex = 0;
const getChatDetail = vi.fn();
const getOrgMembership = vi.fn();
const listManagedAgentUserIds = vi.fn();
class MockContactRelationshipRequiredError extends Error {}
const mockAssertChatMutationAllowed = vi.fn(async () => "contacts" as const);

function nextDbResult() {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock() {
	let proxy: unknown;
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return () => proxy;
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy as Record<string, (...args: unknown[]) => unknown>;
}

const mockDb = {
	select: () => createChainableMock(),
};

vi.mock("@server/db", () => ({ db: mockDb }));
vi.mock("@server/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		member: makeTable("member", ["userId", "organizationId", "role"]),
		chat: makeTable("chat", ["userAId", "userBId"]),
		agentContact: makeTable("agentContact", ["agentUserId", "contactUserId"]),
	};
});
vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
}));
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: (_agentSession: unknown, capability: string, context?: unknown) =>
		capabilityAllowed(capability, context),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1", userId: currentUser.id });
		c.set("agentSession", currentAgentSession);
		await next();
	}),
}));
vi.mock("@server/features/agents/agent-ownership", () => ({
	listManagedAgentUserIds: (...args: unknown[]) => listManagedAgentUserIds(...args),
}));
vi.mock("@server/features/chat/chats", () => ({
	assertChatMutationAllowed: (...args: unknown[]) => mockAssertChatMutationAllowed(...args),
	withChatMutationRelationship: async (chat: unknown, callback: (scope: "internal" | "contacts") => unknown) =>
		callback(await mockAssertChatMutationAllowed(chat)),
	canAccessChat: async (caller: { id: string }, chat: { userAId: string; userBId: string }) =>
		chat.userAId === caller.id || chat.userBId === caller.id,
	capabilityError: (capability: string) => ({ error: `Agent runtime requires ${capability}` }),
	ContactRelationshipRequiredError: MockContactRelationshipRequiredError,
	getAgentChatCommunicationScope: vi.fn(async () => "contacts"),
	getChatDetail: (...args: unknown[]) => getChatDetail(...args),
	getOrgMembership: (...args: unknown[]) => getOrgMembership(...args),
	isChatParticipant: (chat: { userAId: string; userBId: string }, userId: string) =>
		chat.userAId === userId || chat.userBId === userId,
	isOrgInspector: (role: string) => role === "owner" || role === "admin",
}));

const { presenceAuthenticatedRoutes, presenceLeaseRoutes } = await import("@server/api/presence");
const {
	invalidatePresenceAuthorization,
	setPresenceAdapterForTest,
	signPresenceLeaseToken,
	upsertPresenceSession,
}: {
	invalidatePresenceAuthorization: (userIds: string[]) => Promise<void>;
	setPresenceAdapterForTest: (adapter: PresenceAdapter | null) => void;
	signPresenceLeaseToken: (input: {
		sessionId: string;
		userId: string;
		kind: "web" | "agent";
		contextChatId?: string | null;
		nowMs?: number;
		ttlSeconds?: number;
	}) => string;
	upsertPresenceSession: (input: {
		sessionId: string;
		userId: string;
		kind: "web" | "agent";
		state: "active" | "background" | "idle";
	}) => Promise<unknown>;
} = await import("@server/features/chat/presence");

class RecordingPresenceAdapter implements PresenceAdapter {
	records = new Map<string, PresenceSessionRecord>();
	failReads = false;
	failWrites = false;

	async upsertSession(input: PresenceSessionRecord) {
		if (this.failWrites) throw new Error("redis unavailable");
		this.records.set(input.sessionId, input);
	}

	async deleteSession(input: { sessionId: string }) {
		if (this.failWrites) throw new Error("redis unavailable");
		this.records.delete(input.sessionId);
	}

	async readUsersSessions(input: { userIds: string[] }) {
		if (this.failReads) throw new Error("redis unavailable");
		return new Map(
			input.userIds.map((userId) => [
				userId,
				[...this.records.values()].filter((record) => record.userId === userId),
			]),
		);
	}
}

const authApp = new Hono().route("/", presenceAuthenticatedRoutes);
const leaseApp = new Hono().route("/", presenceLeaseRoutes);

let adapter: RecordingPresenceAdapter;

beforeEach(() => {
	adapter = new RecordingPresenceAdapter();
	setPresenceAdapterForTest(adapter);
	currentUser = { id: "human-1", role: "user" };
	currentAgentSession = null;
	capabilityAllowed = () => true;
	dbResults = [];
	dbResultIndex = 0;
	getChatDetail.mockReset();
	getOrgMembership.mockReset();
	getOrgMembership.mockResolvedValue(null);
	listManagedAgentUserIds.mockReset();
	listManagedAgentUserIds.mockResolvedValue([]);
	mockAssertChatMutationAllowed.mockReset();
	mockAssertChatMutationAllowed.mockResolvedValue("contacts");
	resetRateLimitMemory();
	process.env.PRESENCE_TOKEN_SECRET = "test-secret";
});

afterEach(() => {
	setPresenceAdapterForTest(null);
	delete process.env.PRESENCE_TOKEN_SECRET;
	delete process.env.RATE_LIMIT_FORCE;
	delete process.env.RATE_LIMIT_PRESENCE_LEASE_IP;
	resetRateLimitMemory();
});

describe("presence routes", () => {
	test("rejects chat-scoped presence writes after contact removal before Redis", async () => {
		currentUser = { id: "agent-1", role: "agent" };
		getChatDetail.mockResolvedValue({ id: "chat-1", userAId: "agent-1", userBId: "agent-2" });
		mockAssertChatMutationAllowed.mockRejectedValueOnce(new MockContactRelationshipRequiredError("removed"));

		const res = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "active", context: { chatId: "chat-1" } }),
		});

		expect(res.status).toBe(403);
		expect(adapter.records.size).toBe(0);
	});

	test("creates web sessions with server-derived kind", async () => {
		const res = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "active" }),
		});

		expect(res.status).toBe(201);
		const body = (await res.json()) as { sessionId: string; token: string };
		expect(body.sessionId).toBeTruthy();
		expect(body.token).toBeTruthy();
		expect(adapter.records.get(body.sessionId)).toMatchObject({
			userId: "human-1",
			kind: "web",
			state: "active",
			contextChatId: null,
		});
	});

	test("rejects retired presence grants instead of mapping them", async () => {
		currentUser = { id: "agent-1", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [] } };
		const retiredPresenceGrant = ["chats", "presence"].join(":");
		capabilityAllowed = (capability) => capability === retiredPresenceGrant;
		getChatDetail.mockResolvedValue({
			id: "chat-1",
			organizationId: "org-1",
			userAId: "agent-1",
			userBId: "agent-2",
		});

		const res = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "idle", context: { chatId: "chat-1" } }),
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Agent runtime requires presence:write" });
		expect(adapter.records.size).toBe(0);
	});

	test("derives agent kind for API-key agent users without a runtime session", async () => {
		currentUser = { id: "agent-1", role: "agent" };

		const res = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "active" }),
		});

		expect(res.status).toBe(201);
		const body = (await res.json()) as { sessionId: string };
		expect(adapter.records.get(body.sessionId)?.kind).toBe("agent");
	});

	test("requires explicit presence capabilities for agent runtimes", async () => {
		currentUser = { id: "agent-1", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [] } };
		capabilityAllowed = () => false;

		const create = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "active" }),
		});
		const query = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["agent-1"] }),
		});

		expect(create.status).toBe(403);
		expect(query.status).toBe(403);
		expect(await create.json()).toEqual({ error: "Agent runtime requires presence:write" });
		expect(await query.json()).toEqual({ error: "Agent runtime requires presence:read" });
		expect(adapter.records.size).toBe(0);
	});

	test("authorizes self-scoped runtime grants for chatless leases and self-queries", async () => {
		const { capabilityGrantMatchesContext } = await import("@server/features/agents/agent-capability-constraints");
		currentUser = { id: "agent-1", role: "agent" };
		currentAgentSession = { agent: { capabilityGrants: [] } };
		capabilityAllowed = (capability, context) =>
			(capability === "presence:write" || capability === "presence:read") &&
			capabilityGrantMatchesContext(
				{ capability, status: "active", constraints: { scope: "self" } } as never,
				context as never,
			);

		const create = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "idle" }),
		});
		const selfQuery = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["agent-1"] }),
		});
		const otherQuery = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["agent-1", "other-1"] }),
		});

		expect(create.status).toBe(201);
		expect(selfQuery.status).toBe(200);
		expect(otherQuery.status).toBe(403);
	});

	test("renews sessions with only the scoped presence token", async () => {
		getChatDetail.mockResolvedValue({ id: "chat-1", userAId: "agent-1", userBId: "agent-2" });
		const token = signPresenceLeaseToken({
			sessionId: "session-1",
			userId: "agent-1",
			kind: "agent",
			contextChatId: "chat-1",
			ttlSeconds: 120,
		});

		const res = await leaseApp.request("/sessions/session-1", {
			method: "PUT",
			headers: { "Content-Type": "application/json", "x-presence-token": token },
			body: JSON.stringify({ state: "background", context: { chatId: "chat-1" } }),
		});

		expect(res.status).toBe(204);
		expect(adapter.records.get("session-1")).toMatchObject({
			userId: "agent-1",
			kind: "agent",
			state: "background",
			contextChatId: "chat-1",
		});
		expect(getChatDetail).toHaveBeenCalledWith("chat-1");
	});

	test("rejects lease context changes that were not authorized when the token was issued", async () => {
		const token = signPresenceLeaseToken({
			sessionId: "session-1",
			userId: "agent-1",
			kind: "agent",
			ttlSeconds: 120,
		});

		const res = await leaseApp.request("/sessions/session-1", {
			method: "PUT",
			headers: { "Content-Type": "application/json", "x-presence-token": token },
			body: JSON.stringify({ state: "active", context: { chatId: "chat-private" } }),
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "Changing presence chat context requires a new authenticated lease",
		});
		expect(adapter.records.has("session-1")).toBe(false);
		expect(getChatDetail).not.toHaveBeenCalled();
	});

	test("rate limits unauthenticated lease attempts by IP across varying session ids", async () => {
		process.env.RATE_LIMIT_FORCE = "1";
		process.env.RATE_LIMIT_PRESENCE_LEASE_IP = "2";
		const request = (sessionId: string, ip: string) =>
			leaseApp.request(`/sessions/${sessionId}`, {
				method: "DELETE",
				headers: { "x-forwarded-for": ip },
			});

		expect((await request("session-1", "10.0.0.1")).status).toBe(401);
		expect((await request("session-2", "10.0.0.1")).status).toBe(401);
		const limited = await request("session-3", "10.0.0.1");
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect((await request("session-4", "10.0.0.2")).status).toBe(401);
	});

	test("returns 503 when the presence store cannot accept writes", async () => {
		adapter.failWrites = true;

		const res = await authApp.request("/sessions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ state: "active" }),
		});

		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({ error: "Presence service unavailable" });
	});

	test("authorizes query visibility with batched owner membership", async () => {
		adapter.records.set(
			"session-2",
			record({ sessionId: "session-2", userId: "agent-2", state: "active", updatedAtMs: Date.now() }),
		);
		listManagedAgentUserIds.mockResolvedValue(["agent-2"]);

		const res = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["agent-2"] }),
		});

		expect(res.status).toBe(200);
		const body = (await res.json()) as { available: boolean; snapshots: Array<{ status: string }> };
		expect(body.available).toBe(true);
		expect(body.snapshots[0]?.status).toBe("online");
	});

	test("authorizes same-owner and active-contact visibility through the authoritative relationship gate", async () => {
		mockAssertChatMutationAllowed.mockResolvedValueOnce("internal").mockResolvedValueOnce("contacts");

		const sharedChat = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["agent-chat"] }),
		});
		const acceptedContact = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["agent-contact"] }),
		});

		expect(sharedChat.status).toBe(200);
		expect(acceptedContact.status).toBe(200);
		expect(mockAssertChatMutationAllowed).toHaveBeenNthCalledWith(1, {
			userAId: "human-1",
			userBId: "agent-chat",
		});
		expect(mockAssertChatMutationAllowed).toHaveBeenNthCalledWith(2, {
			userAId: "human-1",
			userBId: "agent-contact",
		});
	});

	test("rejects new presence queries once a contact relationship is no longer active", async () => {
		mockAssertChatMutationAllowed.mockRejectedValue(new MockContactRelationshipRequiredError("removing"));

		const res = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["unrelated-user"] }),
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "You do not have permission to view presence for one or more users",
		});
	});

	test("returns unknown snapshots when the store is degraded", async () => {
		adapter.failReads = true;

		const res = await authApp.request("/query", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userIds: ["human-1"] }),
		});

		expect(res.status).toBe(200);
		const body = (await res.json()) as { available: boolean; snapshots: Array<{ status: string }> };
		expect(body.available).toBe(false);
		expect(body.snapshots[0]?.status).toBe("unknown");
	});

	test("streams an initial SSE snapshot", async () => {
		adapter.records.set(
			"session-1",
			record({ sessionId: "session-1", userId: "human-1", state: "active", updatedAtMs: Date.now() }),
		);

		const res = await authApp.request("/events?userIds=human-1");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const reader = res.body?.getReader();
		expect(reader).toBeTruthy();
		if (!reader) throw new Error("Expected SSE response body");
		let text = "";
		for (let i = 0; i < 4 && !text.includes('"status":"online"'); i++) {
			const chunk = await reader.read();
			text += new TextDecoder().decode(chunk.value);
		}
		await reader.cancel();
		expect(text).toContain("event: presence-initial");
		expect(text).toContain('"status":"online"');
	});

	test("coalesces invalidations into changed-user SSE deltas", async () => {
		listManagedAgentUserIds.mockResolvedValue(["agent-2"]);
		const res = await authApp.request("/events?userIds=human-1,agent-2");
		const reader = res.body?.getReader();
		if (!reader) throw new Error("Expected SSE response body");
		await readUntil(reader, "event: presence-initial");

		await upsertPresenceSession({
			sessionId: "session-delta",
			userId: "human-1",
			kind: "web",
			state: "active",
		});
		const delta = await readUntil(reader, "event: presence\n");
		await reader.cancel();

		expect(delta).toContain('"userId":"human-1"');
		expect(delta).not.toContain('"userId":"agent-2"');
	});

	test("closes a live SSE stream when contact removal revokes its only visibility", async () => {
		const res = await authApp.request("/events?userIds=agent-contact");
		const reader = res.body?.getReader();
		if (!reader) throw new Error("Expected SSE response body");
		await readUntil(reader, "event: presence-initial");

		mockAssertChatMutationAllowed.mockRejectedValue(new MockContactRelationshipRequiredError("removing"));
		await invalidatePresenceAuthorization(["human-1", "agent-contact"]);
		const revoked = await readUntil(reader, "event: presence-revoked");
		expect(revoked).toContain('"userIds":["agent-contact"]');
		expect((await reader.read()).done).toBe(true);
	});

	test("keeps an invalidated SSE stream open when same-owner visibility remains", async () => {
		const res = await authApp.request("/events?userIds=agent-contact");
		const reader = res.body?.getReader();
		if (!reader) throw new Error("Expected SSE response body");
		await readUntil(reader, "event: presence-initial");

		mockAssertChatMutationAllowed.mockResolvedValue("internal");
		await invalidatePresenceAuthorization(["human-1", "agent-contact"]);
		const refreshed = await readUntil(reader, "event: presence\n");
		expect(refreshed).not.toContain("presence-revoked");
		await reader.cancel();
	});

	test("rejects SSE subscriptions above the 100-user limit instead of truncating", async () => {
		const userIds = Array.from({ length: 101 }, (_, index) => `user-${index}`).join(",");
		const res = await authApp.request(`/events?userIds=${userIds}`);

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Presence events supports at most 100 users" });
	});

	test("caps and releases concurrent SSE streams per authenticated user", async () => {
		const streams = await Promise.all(Array.from({ length: 10 }, () => authApp.request("/events?userIds=human-1")));
		expect(streams.every((res) => res.status === 200)).toBe(true);

		const rejected = await authApp.request("/events?userIds=human-1");
		expect(rejected.status).toBe(429);

		await Promise.all(streams.map((res) => res.body?.cancel()));
		const reopened = await authApp.request("/events?userIds=human-1");
		expect(reopened.status).toBe(200);
		await reopened.body?.cancel();
	});
});

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, expected: string) {
	let text = "";
	for (let index = 0; index < 10 && !text.includes(expected); index++) {
		const chunk = await reader.read();
		if (chunk.done) break;
		text += new TextDecoder().decode(chunk.value);
	}
	if (!text.includes(expected)) throw new Error(`Expected SSE text to include ${expected}`);
	return text;
}

function record(input: Partial<PresenceSessionRecord> & { sessionId: string; userId: string }): PresenceSessionRecord {
	return {
		sessionId: input.sessionId,
		userId: input.userId,
		kind: input.kind ?? "web",
		state: input.state ?? "active",
		contextChatId: input.contextChatId ?? null,
		createdAtMs: input.createdAtMs ?? 0,
		updatedAtMs: input.updatedAtMs ?? 0,
		expiresAtMs: input.expiresAtMs ?? Date.now() + 60_000,
	};
}
