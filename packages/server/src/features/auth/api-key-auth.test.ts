import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	verifyApiKey: vi.fn(),
	getSession: vi.fn(),
	getAgentSession: vi.fn(),
	userFindFirst: vi.fn(),
	memberFindFirst: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		query: {
			user: { findFirst: mocks.userFindFirst },
			member: { findFirst: mocks.memberFindFirst },
		},
	},
}));

vi.mock("./auth", () => ({
	auth: {
		api: {
			verifyApiKey: mocks.verifyApiKey,
			getSession: mocks.getSession,
			getAgentSession: mocks.getAgentSession,
		},
	},
}));

import type { AuthType } from "./middleware";
import { setupAuth } from "./middleware";

const userId = "00000000-0000-4000-8000-000000000001";

const organizationId = "00000000-0000-4000-8000-000000000002";

const secret = `yello_${"a".repeat(64)}`;

const principal = (c: { get: <K extends keyof AuthType>(key: K) => AuthType[K] }) => ({
	userId: c.get("user")?.id ?? null,
	agent: c.get("agentSession"),
	organizationId: c.get("activeOrganizationId"),
});

const testApp = () =>
	new Hono<{ Variables: AuthType }>().basePath("/api").route(
		"/",
		new Hono<{ Variables: AuthType }>()
			.use("*", setupAuth)
			.get("/agents", (c) => c.json(principal(c)))
			.patch("/agents/self", (c) => c.json(principal(c)))
			.patch("/agents/:agentId", (c) => c.json(principal(c)))
			.get("/billing/status", (c) => c.json(principal(c)))
			.post("/events", (c) => c.json(principal(c)))
			.get("/inbox/subscriptions", (c) => c.json(principal(c))),
	);

const request = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
	testApp().request(path, { method: init.method, headers: { "x-api-key": secret, ...init.headers } });

const key = (scopes: string[], metadata: unknown = { organizationId: null }) => ({
	valid: true,
	error: null,
	key: { id: "key", referenceId: userId, permissions: { scopes }, metadata },
});

describe("API key authentication", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.userFindFirst.mockResolvedValue({ id: userId, banned: false });
	});

	it("resolves a scoped key to its owner without a session", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"]));

		const response = await request("/api/agents");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ userId, agent: null, organizationId: null });
		expect(mocks.verifyApiKey).toHaveBeenCalledWith({ body: { key: secret } });
		expect(mocks.getSession).not.toHaveBeenCalled();
		expect(mocks.getAgentSession).not.toHaveBeenCalled();
	});

	it("checks a HEAD request against the GET route's scope", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"]));

		expect((await request("/api/agents", { method: "HEAD" })).status).toBe(200);

		mocks.verifyApiKey.mockResolvedValue(key(["agents:write"]));
		expect((await request("/api/agents", { method: "HEAD" })).status).toBe(403);
		expect((await request("/api/billing/status", { method: "HEAD" })).status).toBe(403);
	});

	it("rejects a key without the endpoint's scope", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"]));

		const response = await request("/api/agents/00000000-0000-4000-8000-000000000009", { method: "PATCH" });

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "Requires scope agents:write" });
	});

	it("denies endpoints absent from the scope map", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read", "agents:write"]));

		const response = await request("/api/billing/status");

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "api_key_forbidden" });
	});

	it("denies a literal route shadowed by a listed parameter route", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:write"]));

		const response = await request("/api/agents/self", { method: "PATCH" });

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "api_key_forbidden" });
	});

	it("publishes events with events:publish but never reaches an agent's inbox", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["events:publish"]));
		expect((await request("/api/events", { method: "POST" })).status).toBe(200);

		mocks.verifyApiKey.mockResolvedValue(key(["events:read"]));
		const unscoped = await request("/api/events", { method: "POST" });
		expect(unscoped.status).toBe(403);
		expect(await unscoped.json()).toEqual({ error: "Requires scope events:publish" });

		mocks.verifyApiKey.mockResolvedValue(key(["events:publish", "events:read", "events:write"]));
		const inbox = await request("/api/inbox/subscriptions");
		expect(inbox.status).toBe(403);
		expect(await inbox.json()).toMatchObject({ error: "api_key_forbidden" });
	});

	it("rejects invalid, expired, or deleted keys", async () => {
		mocks.verifyApiKey.mockResolvedValue({ valid: false, error: { code: "KEY_EXPIRED" }, key: null });

		const response = await request("/api/agents");

		expect(response.status).toBe(401);
		expect(mocks.userFindFirst).not.toHaveBeenCalled();
	});

	it("rejects malformed keys without a lookup", async () => {
		for (const value of ["", "yello_short", `sk_${"a".repeat(64)}`])
			expect((await request("/api/agents", { headers: { "x-api-key": value } })).status).toBe(401);

		expect(mocks.verifyApiKey).not.toHaveBeenCalled();
	});

	it("rejects a key sent alongside a bearer token", async () => {
		const response = await request("/api/agents", { headers: { authorization: "Bearer token" } });

		expect(response.status).toBe(400);
		expect(mocks.verifyApiKey).not.toHaveBeenCalled();
	});

	it("rejects keys owned by banned users", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"]));
		mocks.userFindFirst.mockResolvedValue({ id: userId, banned: true });

		expect((await request("/api/agents")).status).toBe(401);

		mocks.userFindFirst.mockResolvedValue({ id: userId, banned: true, banExpires: new Date(Date.now() + 60_000) });
		expect((await request("/api/agents")).status).toBe(401);
	});

	it("accepts keys again once a temporary ban has expired", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"]));
		mocks.userFindFirst.mockResolvedValue({ id: userId, banned: true, banExpires: new Date(Date.now() - 60_000) });

		expect((await request("/api/agents")).status).toBe(200);
	});

	it("runs an org-pinned key in its organization while the owner is a member", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"], { organizationId }));
		mocks.memberFindFirst.mockResolvedValue({ id: "member" });

		const response = await request("/api/agents");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ userId, agent: null, organizationId });
		expect(mocks.memberFindFirst).toHaveBeenCalledWith({
			where: { organizationId: { eq: organizationId }, userId: { eq: userId } },
		});
	});

	it("rejects an org-pinned key after the owner leaves the organization", async () => {
		mocks.verifyApiKey.mockResolvedValue(key(["agents:read"], { organizationId }));
		mocks.memberFindFirst.mockResolvedValue(undefined);

		expect((await request("/api/agents")).status).toBe(401);
	});
});
