import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Actor = { user: { id: string }; agent: { id: string; capabilityGrants: Array<{ capability: string }> } | null };
let actor: Actor = { user: { id: "owner-1" }, agent: null };
const chat = { id: "chat-1", agentAId: "agent-1", agentBId: "agent-2", createdAt: new Date() };

const rowsByTable: Record<string, unknown[]> = { grants: [], requests: [] };
const db = {
	query: {
		chatShareGrant: { findFirst: vi.fn() },
		chatPermissionRequest: { findFirst: vi.fn() },
	},
	select: vi.fn(() => {
		let table = "";
		const chain = {
			from(value: { _name: string }) {
				table = value._name;
				return chain;
			},
			where: vi.fn(async () => rowsByTable[table] ?? []),
		};
		return chain;
	}),
	update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(async () => []) })) })),
};
vi.mock("@server/db", () => ({ db }));
vi.mock("@server/db/schema", () => ({
	chatShareGrant: {
		_name: "grants",
		id: {},
		chatId: {},
		fromAgentId: {},
		revokedAt: {},
		createdAt: {},
		category: {},
		valueHash: {},
	},
	chatPermissionRequest: { _name: "requests", id: {}, chatId: {}, fromAgentId: {} },
}));

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	const requireAuth = createMiddleware(async (c, next) => {
		c.set("user", actor.user);
		c.set("agent", actor.agent);
		await next();
	});
	const requireHuman = createMiddleware(async (c, next) => {
		if (actor.agent) return c.json({ error: "Unauthorized" }, 401);
		await next();
	});
	return {
		requireAuth,
		requireHuman,
		agentHasCapability: (agent: Actor["agent"], capability: string) =>
			!agent || agent.capabilityGrants.some((grant) => grant.capability === capability),
	};
});

const canManageChatAgent = vi.fn(async () => true);
vi.mock("@server/features/chat/access", () => ({
	ContactRelationshipRequiredError: class ContactRelationshipRequiredError extends Error {},
	canHumanAccessChat: vi.fn(async () => true),
	canManageChatAgent,
	getChatDetail: vi.fn(async () => chat),
	getDirectionalContactPolicy: vi.fn(async () => null),
	isChatParticipant: (value: typeof chat, id: string) => value.agentAId === id || value.agentBId === id,
	otherParticipant: (value: typeof chat, id: string) => (value.agentAId === id ? value.agentBId : value.agentAId),
	withChatMutationRelationship: async (
		_chat: unknown,
		callback: (scope: "contacts", generation: null) => Promise<unknown>,
	) => callback("contacts", null),
}));

const setChatPolicy = vi.fn(async () => ({ version: 1, pii: { email: "ask" } }));
vi.mock("@server/features/data-sharing/policy", () => ({
	getChatPolicy: vi.fn(async () => null),
	resolveCategoryModes: vi.fn(() => ({ email: "redact" })),
	setChatPolicy,
}));
vi.mock("@server/features/data-sharing/events", () => ({ appendDataSharingEvent: vi.fn(async () => undefined) }));
vi.mock("@server/features/data-sharing/requests", () => ({
	createPermissionRequest: vi.fn(async () => ({
		created: true,
		preview: "a***@example.com",
		row: { id: "request-1", approvedAt: null, deniedAt: null, expiresAt: new Date(Date.now() + 60_000) },
	})),
	decidePermissionRequest: vi.fn(async () => ({ ok: "approved", grantId: "grant-1" })),
	permissionRequestStatus: vi.fn(() => "pending"),
}));
vi.mock("@server/infra/secret-encryption", () => ({ decryptSecret: vi.fn(async () => "revealed") }));

const { default: permissions, permissionRequests } = await import("@server/api/permissions");
const app = new Hono().route("/chats", permissions).route("/permission-requests", permissionRequests);

describe("mounted permission actor surface", () => {
	beforeEach(() => {
		actor = { user: { id: "owner-1" }, agent: null };
		canManageChatAgent.mockResolvedValue(true);
		setChatPolicy.mockClear();
	});

	test("a human manager can inspect and edit its agent's outbound policy", async () => {
		expect((await app.request("/chats/chat-1/permissions?senderAgentId=agent-1")).status).toBe(200);
		const response = await app.request("/chats/chat-1/policy", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ senderAgentId: "agent-1", pii: { email: "ask" }, topics: ["reserved"] }),
		});
		expect(response.status).toBe(200);
		expect(setChatPolicy).toHaveBeenCalledWith("chat-1", "agent-1", {
			pii: { email: "ask" },
			topics: ["reserved"],
		});
	});

	test("an agent may inspect and request only for itself with data:request", async () => {
		actor = {
			user: { id: "agent-user" },
			agent: { id: "agent-1", capabilityGrants: [{ capability: "data:request" }] },
		};
		expect((await app.request("/chats/chat-1/permissions")).status).toBe(200);
		const request = await app.request("/chats/chat-1/permissions/requests", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ category: "email", value: "a@example.com" }),
		});
		expect(request.status).toBe(201);
		expect(
			(
				await app.request("/chats/chat-1/policy", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ senderAgentId: "agent-1", pii: { email: "ask" } }),
				})
			).status,
		).toBe(403);
	});

	test("an agent without data:request cannot inspect modes or create a request", async () => {
		actor = { user: { id: "agent-user" }, agent: { id: "agent-1", capabilityGrants: [] } };
		expect((await app.request("/chats/chat-1/permissions")).status).toBe(403);
		expect(
			(
				await app.request("/chats/chat-1/permissions/requests", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ category: "email", value: "a@example.com" }),
				})
			).status,
		).toBe(403);
	});
});
