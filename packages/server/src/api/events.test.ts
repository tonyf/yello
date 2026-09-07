import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	assertRoute: vi.fn(),
	read: vi.fn(),
	getSession: vi.fn(),
	profile: vi.fn(),
	open: vi.fn(),
}));
vi.mock("@server/db", () => ({ db: { query: { agentProfile: { findFirst: mocks.profile } } } }));
vi.mock("@server/features/auth/auth", () => ({ auth: {} }));
vi.mock("@server/features/auth", async () => ({
	...(await import("@server/features/auth/middleware")),
	auth: { api: { getAgentSession: mocks.getSession } },
	agentHasCapability: (agent: { capabilityGrants: Array<{ capability: string }> }, capability: string) =>
		agent.capabilityGrants.some((grant) => grant.capability === capability),
}));
vi.mock("@server/features/events/authorization", () => ({ createEventAuthorization: async () => mocks.getSession }));
vi.mock("@server/features/events/routes", () => ({
	assertEventRoute: mocks.assertRoute,
	registerEventRoute: vi.fn(),
	listEventRoutes: vi.fn(),
	disconnectEventRoute: vi.fn(),
}));
vi.mock("@server/features/events/store", async (original) => ({
	...(await original<typeof import("@server/features/events/store")>()),
	readAgentEvents: mocks.read,
	openEventSource: mocks.open,
	authorizeEventSource: vi.fn(),
}));

import events from "./events";

const agentId = "10000000-0000-4000-8000-000000000001";
const userId = "20000000-0000-4000-8000-000000000001";
const routeId = "30000000-0000-4000-8000-000000000001";
const chatId = "40000000-0000-4000-8000-000000000001";
const source = { kind: "chat" as const, id: chatId, generation: "50000000-0000-4000-8000-000000000001" };
const session = {
	userId,
	user: { id: userId, name: "Owner", email: "owner@test.invalid" },
	agent: { id: "runtime", hostId: "auth-host", capabilityGrants: [{ capability: "chats:read", status: "active" }] },
};
function request(path: string, token?: string, authenticated = true, lastEventId?: string) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", authenticated ? session.user : null);
			c.set("agent", null);
			c.set("activeOrganizationId", null);
			c.set("agentSession", authenticated ? (session as unknown as NonNullable<AuthType["agentSession"]>) : null);
			await next();
		})
		.route("/events", events)
		.request(`/events${path}${path.includes("?") ? "&" : "?"}version=2&generation=${source.generation}`, {
			headers: {
				...(token ? { "x-yello-route-token": token } : {}),
				...(lastEventId ? { "last-event-id": lastEventId } : {}),
			},
		});
}
beforeEach(() => {
	vi.clearAllMocks();
	mocks.profile.mockResolvedValue({ id: agentId, agentAuthId: "runtime", userId });
	mocks.getSession.mockResolvedValue(session);
	mocks.assertRoute.mockReset().mockResolvedValue({ source, startNextSeqNum: "0" });
	mocks.open.mockResolvedValue({
		source,
		backend: {
			tail: async () => "0",
			read: async () => [],
			follow: async function* () {
				for (let i = 0; i < 300; i++)
					yield { seqNum: String(i), body: "", timestamp: new Date().toISOString(), command: true };
			},
		},
	});
	mocks.read.mockResolvedValue({ version: 2, source, fromSeqNum: "0", nextSeqNum: "0", events: [], hasMore: false });
});
it("does not stream without agent authentication and a registered destination", async () => {
	expect((await request(`/stream?chatId=${chatId}`, undefined, false)).status).toBe(401);
	expect((await request(`/stream?chatId=${chatId}`)).status).toBe(400);
	expect(mocks.read).not.toHaveBeenCalled();
});

it("prefers the last emitted checkpoint over the original URL when reconnecting", async () => {
	const follow = vi.fn(async function* () {});
	mocks.open.mockResolvedValue({ source, backend: { tail: async () => "7", follow } });
	const result = await request(`/stream?chatId=${chatId}&routeId=${routeId}&after=0`, "token", true, "7");
	expect(result.status).toBe(200);
	expect(follow).toHaveBeenCalledWith("7", expect.any(AbortSignal));
	await result.body?.cancel();
});
it("rejects another destination's token before returning any events", async () => {
	mocks.assertRoute.mockRejectedValue(new HTTPException(403));
	const result = await request(`/stream?chatId=${chatId}&routeId=${routeId}`, "wrong-token");
	expect(result.status).toBe(403);
	expect(mocks.read).not.toHaveBeenCalled();
	expect(mocks.assertRoute).toHaveBeenCalledWith(
		expect.objectContaining({ agentId, authHostId: "auth-host" }),
		routeId,
		"wrong-token",
		expect.objectContaining({ chatId, routeId }),
	);
});
it("revalidates the route on each SSE page and stops after revocation", async () => {
	mocks.assertRoute
		.mockResolvedValueOnce({ source, startNextSeqNum: "0" })
		.mockResolvedValueOnce({ source, startNextSeqNum: "0" })
		.mockResolvedValueOnce({ source, startNextSeqNum: "0" })
		.mockRejectedValueOnce(new HTTPException(403));
	const result = await request(`/stream?chatId=${chatId}&routeId=${routeId}`, "destination-token");
	expect(result.status).toBe(200);
	const reader = result.body?.getReader();
	if (!reader) throw new Error("Missing stream");
	expect((await reader.read()).done).toBe(false);
	expect(new TextDecoder().decode((await reader.read()).value)).toContain("event_access_denied");
	expect((await reader.read()).done).toBe(true);
	expect(mocks.assertRoute).toHaveBeenCalledTimes(4);
	expect(mocks.getSession).toHaveBeenCalledTimes(3);
});
it("checks destination scope and token for the final page read before dispatch", async () => {
	await request(`?chatId=${chatId}&routeId=${routeId}`, "destination-token");
	expect(mocks.assertRoute).toHaveBeenCalledWith(
		expect.objectContaining({ agentId, authHostId: "auth-host" }),
		routeId,
		"destination-token",
		expect.objectContaining({ chatId, routeId }),
	);
});
it("rejects swarm scopes instead of silently delivering chat events", async () => {
	expect((await request(`?swarmId=${chatId}`)).status).toBe(400);
	expect((await request(`?chatId=${chatId}&swarmId=${chatId}`)).status).toBe(400);
	expect(mocks.read).not.toHaveBeenCalled();
});
