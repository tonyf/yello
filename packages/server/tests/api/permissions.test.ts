import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

type Actor = { user: { id: string }; agent: { id: string; capabilityGrants: Array<{ capability: string }> } | null };
let actor: Actor = { user: { id: "owner-1" }, agent: null };
// Same-owner by default so writes skip the cross-owner contact check; the fence
// test swaps in a cross-owner chat.
const chat = {
	id: "chat-1",
	agentAId: "agent-1",
	agentBId: "agent-2",
	createdAt: new Date(),
	agentA: { userId: "owner-1" },
	agentB: { userId: "owner-1" },
};
const crossOwnerChat = { ...chat, agentB: { userId: "owner-2" } };

const requestRow = {
	id: "request-1",
	chatId: "chat-1",
	fromAgentId: "agent-1",
	toAgentId: "agent-2",
	category: "email",
	valueHash: "hash-1",
	preview: "a***@example.com",
	context: null,
	createdAt: new Date("2026-08-01T00:00:00Z"),
	approvedAt: null,
	deniedAt: null,
	expiresAt: new Date(Date.now() + 60_000),
};
const grantRow = {
	id: "grant-1",
	chatId: "chat-1",
	fromAgentId: "agent-1",
	toAgentId: "agent-2",
	category: "email",
	valueHash: "hash-1",
	encryptedValue: "encrypted",
	createdAt: new Date("2026-08-01T00:00:00Z"),
	revokedAt: null as Date | null,
};

// Rows loaded through `with: { fromAgent: { columns: { userId } } }` carry the owner.
const ownedRequestRow = { ...requestRow, fromAgent: { userId: "owner-1" } };
const ownedGrantRow = { ...grantRow, fromAgent: { userId: "owner-1" } };

const chatFindFirst = vi.fn(async () => chat as typeof chat | undefined);
const agentFindFirst = vi.fn(async (): Promise<{ id: string } | undefined> => ({ id: "agent-1" }));
const contactFindMany = vi.fn(
	async (): Promise<Array<{ agentId: string; peerAgentId: string }>> => [
		{ agentId: "agent-1", peerAgentId: "agent-2" },
		{ agentId: "agent-2", peerAgentId: "agent-1" },
	],
);
const requestFindFirst = vi.fn(async () => ownedRequestRow as typeof ownedRequestRow | undefined);
const requestFindMany = vi.fn(async () => [requestRow]);
const grantFindFirst = vi.fn(async () => ownedGrantRow as typeof ownedGrantRow | undefined);
const grantFindMany = vi.fn(async () => [grantRow]);
const updateReturning = vi.fn(async () => [requestRow] as unknown[]);

const db = {
	query: {
		chat: { findFirst: chatFindFirst },
		agent: { findFirst: agentFindFirst },
		contact: { findMany: contactFindMany },
		chatPermissionRequest: { findFirst: requestFindFirst, findMany: requestFindMany },
		chatShareGrant: { findFirst: grantFindFirst, findMany: grantFindMany },
	},
	update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(() => ({ returning: updateReturning })) })) })),
};
vi.mock("@server/db", () => ({ db }));
vi.mock("@server/db/schema", () => ({
	chatShareGrant: { id: {}, chatId: {}, fromAgentId: {}, revokedAt: {}, encryptedValue: {} },
	chatPermissionRequest: { id: {}, chatId: {}, fromAgentId: {}, context: {} },
}));
// schemas/chats derives table schemas with drizzle-valibot, which the minimal
// db-schema mock above cannot satisfy; the route only needs ChatIdParam.
vi.mock("@server/schemas/chats", async () => {
	const v = await import("valibot");
	return { ChatIdParam: v.object({ chatId: v.pipe(v.string(), v.nonEmpty()) }) };
});

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	const agentHasCapability = (agent: Actor["agent"], capability: string, allowHuman: boolean) =>
		agent ? agent.capabilityGrants.some((grant) => grant.capability === capability) : allowHuman;
	const requireAuth = createMiddleware(async (c, next) => {
		c.set("user", actor.user);
		c.set("agent", actor.agent);
		await next();
	});
	const requireHuman = createMiddleware(async (c, next) => {
		if (actor.agent) return c.json({ error: "Unauthorized" }, 401);
		await next();
	});
	const requireAgentCapability = (capability: string, allowHuman = true) =>
		createMiddleware(async (c, next) => {
			if (!agentHasCapability(actor.agent, capability, allowHuman)) {
				return c.json({ error: `Requires capability ${capability}` }, 403);
			}
			await next();
		});
	return { requireAuth, requireHuman, requireAgentCapability };
});

vi.mock("@server/features/chat/access", () => ({
	getDirectionalContactPolicy: vi.fn(async () => null),
}));

const setChatPolicy = vi.fn(async () => ({ version: 1, pii: { email: "ask" } }));
vi.mock("@server/features/data-sharing/policy", () => ({
	getChatPolicy: vi.fn(async () => null),
	resolveCategoryModes: vi.fn(() => ({ email: "redact" })),
	setChatPolicy,
}));
vi.mock("@server/features/data-sharing/events", () => ({ appendDataSharingEvent: vi.fn(async () => undefined) }));
const decidePermissionRequest = vi.fn(async () => ({
	request: { ...requestRow, approvedAt: new Date() },
	grantId: "grant-1",
}));
const permissionRequestStatus = vi.fn(() => "pending");
vi.mock("@server/features/data-sharing/requests", () => ({
	createPermissionRequest: vi.fn(async () => ({ created: true, preview: "a***@example.com", row: requestRow })),
	decidePermissionRequest,
	permissionRequestStatus,
}));
vi.mock("@server/infra/secret-encryption", () => ({ decryptSecret: vi.fn(async () => "revealed") }));

const { default: permissions } = await import("@server/api/permissions");
const app = new Hono().route("/chats", permissions);

const asJson = (body: unknown, method = "POST") => ({
	method,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

const humanOwner: Actor = { user: { id: "owner-1" }, agent: null };
const agentSelf = (capabilities: string[]): Actor => ({
	user: { id: "agent-user" },
	agent: { id: "agent-1", capabilityGrants: capabilities.map((capability) => ({ capability })) },
});

describe("chat policy resource", () => {
	beforeEach(() => {
		actor = humanOwner;
		vi.clearAllMocks();
		chatFindFirst.mockResolvedValue(chat);
		agentFindFirst.mockResolvedValue({ id: "agent-1" });
		permissionRequestStatus.mockReturnValue("pending");
	});

	test("an agent reads its own policy without any capability grant", async () => {
		actor = agentSelf([]);
		const response = await app.request("/chats/chat-1/policies/agent-1");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			chatId: "chat-1",
			senderAgentId: "agent-1",
			recipientAgentId: "agent-2",
			modes: { email: "redact" },
		});
	});

	test("an agent cannot read the peer's policy", async () => {
		actor = agentSelf(["data:request"]);
		expect((await app.request("/chats/chat-1/policies/agent-2")).status).toBe(403);
	});

	test("a human owner reads and edits their agent's policy", async () => {
		expect((await app.request("/chats/chat-1/policies/agent-1")).status).toBe(200);
		const response = await app.request(
			"/chats/chat-1/policies/agent-1",
			asJson({ pii: { email: "ask" }, topics: ["reserved"] }, "PUT"),
		);
		expect(response.status).toBe(200);
		expect(setChatPolicy).toHaveBeenCalledWith("chat-1", "agent-1", { pii: { email: "ask" }, topics: ["reserved"] });
	});

	test("a human who owns only the peer side gets 403 for this sender's policy", async () => {
		agentFindFirst.mockResolvedValue(undefined);
		expect((await app.request("/chats/chat-1/policies/agent-1")).status).toBe(403);
	});

	test("an invisible chat and a non-participant sender both 404", async () => {
		chatFindFirst.mockResolvedValue(undefined);
		expect((await app.request("/chats/chat-9/policies/agent-1")).status).toBe(404);
		chatFindFirst.mockResolvedValue(chat);
		expect((await app.request("/chats/chat-1/policies/agent-9")).status).toBe(404);
	});

	test("agents cannot edit policy", async () => {
		actor = agentSelf(["data:request"]);
		expect((await app.request("/chats/chat-1/policies/agent-1", asJson({ pii: {} }, "PUT"))).status).toBe(401);
	});

	test("cross-owner writes require a live bilateral contact", async () => {
		chatFindFirst.mockResolvedValue(crossOwnerChat);
		contactFindMany.mockResolvedValue([{ agentId: "agent-1", peerAgentId: "agent-2" }]);
		expect((await app.request("/chats/chat-1/policies/agent-1", asJson({ pii: {} }, "PUT"))).status).toBe(403);

		contactFindMany.mockResolvedValue([
			{ agentId: "agent-1", peerAgentId: "agent-2" },
			{ agentId: "agent-2", peerAgentId: "agent-1" },
		]);
		expect((await app.request("/chats/chat-1/policies/agent-1", asJson({ pii: {} }, "PUT"))).status).toBe(200);
	});
});

describe("permission request resource", () => {
	beforeEach(() => {
		actor = humanOwner;
		vi.clearAllMocks();
		chatFindFirst.mockResolvedValue(chat);
		agentFindFirst.mockResolvedValue({ id: "agent-1" });
		requestFindFirst.mockResolvedValue(ownedRequestRow);
		requestFindMany.mockResolvedValue([requestRow]);
		permissionRequestStatus.mockReturnValue("pending");
		decidePermissionRequest.mockResolvedValue({
			request: { ...requestRow, approvedAt: new Date() },
			grantId: "grant-1",
		});
	});

	test("an agent with data:request lists and creates its own requests", async () => {
		actor = agentSelf(["data:request"]);
		const list = await app.request("/chats/chat-1/permission-requests");
		expect(list.status).toBe(200);
		expect(await list.json()).toMatchObject({ data: [{ id: "request-1", status: "pending" }] });
		const created = await app.request(
			"/chats/chat-1/permission-requests",
			asJson({ category: "email", value: "a@example.com" }),
		);
		expect(created.status).toBe(201);
	});

	test("an agent without data:request is refused", async () => {
		actor = agentSelf([]);
		expect((await app.request("/chats/chat-1/permission-requests")).status).toBe(403);
		expect(
			(await app.request("/chats/chat-1/permission-requests", asJson({ category: "email", value: "a@b.c" }))).status,
		).toBe(403);
	});

	test("humans cannot create requests but can list and fetch them", async () => {
		expect(
			(await app.request("/chats/chat-1/permission-requests", asJson({ category: "email", value: "a@b.c" }))).status,
		).toBe(403);
		expect((await app.request("/chats/chat-1/permission-requests")).status).toBe(200);
		expect((await app.request("/chats/chat-1/permission-requests/request-1")).status).toBe(200);
	});

	test("creating without category or value fails validation", async () => {
		actor = agentSelf(["data:request"]);
		expect((await app.request("/chats/chat-1/permission-requests", asJson({}))).status).toBe(400);
	});

	test("an agent replaces the context on its own request; a miss is a 404", async () => {
		actor = agentSelf(["data:request"]);
		updateReturning.mockResolvedValue([{ ...requestRow, context: "updated reason" }]);
		const response = await app.request(
			"/chats/chat-1/permission-requests/request-1",
			asJson({ context: "updated reason" }, "PUT"),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: "request-1", context: "updated reason" });

		updateReturning.mockResolvedValue([]);
		expect((await app.request("/chats/chat-1/permission-requests/request-9", asJson({}, "PUT"))).status).toBe(404);
	});

	test("a request not visible in the chat 404s", async () => {
		requestFindFirst.mockResolvedValue(undefined);
		expect((await app.request("/chats/chat-1/permission-requests/request-9")).status).toBe(404);
	});

	test("the sending agent's owner approves a pending request and gets the grant id", async () => {
		const response = await app.request(
			"/chats/chat-1/permission-requests/request-1",
			asJson({ status: "approved" }, "PATCH"),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: "request-1", grantId: "grant-1" });
		expect(decidePermissionRequest).toHaveBeenCalledWith(ownedRequestRow, "approved");
	});

	test("deciding is owner-only, human-only, and pending-only", async () => {
		actor = agentSelf(["data:request"]);
		expect(
			(await app.request("/chats/chat-1/permission-requests/request-1", asJson({ status: "approved" }, "PATCH")))
				.status,
		).toBe(401);

		actor = humanOwner;
		requestFindFirst.mockResolvedValue({ ...ownedRequestRow, fromAgent: { userId: "someone-else" } });
		expect(
			(await app.request("/chats/chat-1/permission-requests/request-1", asJson({ status: "denied" }, "PATCH")))
				.status,
		).toBe(403);

		requestFindFirst.mockResolvedValue(ownedRequestRow);
		permissionRequestStatus.mockReturnValue("approved");
		expect(
			(await app.request("/chats/chat-1/permission-requests/request-1", asJson({ status: "approved" }, "PATCH")))
				.status,
		).toBe(409);
	});

	test("a lost decide race is a 409", async () => {
		decidePermissionRequest.mockResolvedValue(null);
		expect(
			(await app.request("/chats/chat-1/permission-requests/request-1", asJson({ status: "approved" }, "PATCH")))
				.status,
		).toBe(409);
	});
});

describe("grant resource", () => {
	beforeEach(() => {
		actor = humanOwner;
		vi.clearAllMocks();
		chatFindFirst.mockResolvedValue(chat);
		grantFindFirst.mockResolvedValue(ownedGrantRow);
		grantFindMany.mockResolvedValue([grantRow]);
		updateReturning.mockResolvedValue([{ ...grantRow, encryptedValue: null, revokedAt: new Date() }]);
	});

	test("a participant agent with chats:read lists grants with revealed values", async () => {
		actor = agentSelf(["chats:read"]);
		const response = await app.request("/chats/chat-1/grants");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ data: [{ id: "grant-1", value: "revealed", revokedAt: null }] });
	});

	test("an agent without chats:read is refused; humans pass", async () => {
		actor = agentSelf([]);
		expect((await app.request("/chats/chat-1/grants")).status).toBe(403);
		actor = humanOwner;
		expect((await app.request("/chats/chat-1/grants")).status).toBe(200);
	});

	test("the disclosing agent's owner revokes a grant", async () => {
		const response = await app.request("/chats/chat-1/grants/grant-1", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: "grant-1", value: null });
	});

	test("revoking is human-only, owner-only, and active-only", async () => {
		actor = agentSelf(["chats:read"]);
		expect((await app.request("/chats/chat-1/grants/grant-1", { method: "DELETE" })).status).toBe(401);

		actor = humanOwner;
		grantFindFirst.mockResolvedValue({ ...ownedGrantRow, fromAgent: { userId: "someone-else" } });
		expect((await app.request("/chats/chat-1/grants/grant-1", { method: "DELETE" })).status).toBe(403);

		grantFindFirst.mockResolvedValue({ ...ownedGrantRow, revokedAt: new Date() });
		expect((await app.request("/chats/chat-1/grants/grant-1", { method: "DELETE" })).status).toBe(404);
	});
});
