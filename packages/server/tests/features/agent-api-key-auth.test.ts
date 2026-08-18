import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

const verifyApiKey = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());
const getAgentSession = vi.hoisted(() => vi.fn());
const selectedRows = vi.hoisted(() => vi.fn());
const visibilityRow = vi.hoisted(() => vi.fn());
const ownerRow = vi.hoisted(() => vi.fn());

vi.mock("@server/features/auth/auth", () => ({ auth: { api: { verifyApiKey, getSession, getAgentSession } } }));
vi.mock("@server/db", () => ({
	db: {
		query: { agent: { findFirst: visibilityRow }, user: { findFirst: ownerRow } },
		select: () => {
			const chain = {
				innerJoin: () => chain,
				where: () => chain,
				limit: () => selectedRows(),
			};
			return { from: () => chain };
		},
	},
}));

const { agentIsPublic, requireAuth, resolveAgentApiKey, setupAuth } = await import("@server/features/auth/middleware");
const { AGENT_API_KEY_CAPABILITIES } = await import("@server/features/auth/agents");

describe("persistent agent API key authentication", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getSession.mockResolvedValue(null);
		getAgentSession.mockResolvedValue(null);
		verifyApiKey.mockResolvedValue({
			valid: true,
			key: {
				id: "key-1",
				referenceId: "owner-1",
				metadata: { agentId: "agent-1" },
				expiresAt: null,
				createdAt: new Date("2026-08-13T00:00:00.000Z"),
				updatedAt: new Date("2026-08-13T00:00:00.000Z"),
			},
		});
		selectedRows.mockResolvedValue([
			{
				agent: { id: "agent-1", userId: "owner-1", kind: "persistent", status: "active" },
				user: { id: "owner-1", name: "Owner" },
			},
		]);
		visibilityRow.mockResolvedValue({ isPublic: true });
		ownerRow.mockResolvedValue({ banned: false, banExpires: null });
	});

	test("binds a verified key to one active persistent agent and grants every agent capability", async () => {
		const principal = await resolveAgentApiKey("yle_secret");
		expect(verifyApiKey).toHaveBeenCalledWith({ body: { configId: "agent", key: "yle_secret" } });
		expect(principal?.agent.id).toBe("agent-1");
		expect(principal?.agent.capabilityGrants.map((grant) => grant.capability)).toEqual(AGENT_API_KEY_CAPABILITIES);
	});

	test("rejects keys without an agent binding and keys whose bound row is unavailable", async () => {
		verifyApiKey.mockResolvedValueOnce({ valid: true, key: { id: "key-1", metadata: null } });
		await expect(resolveAgentApiKey("unbound")).resolves.toBeNull();
		expect(selectedRows).not.toHaveBeenCalled();

		selectedRows.mockResolvedValueOnce([]);
		await expect(resolveAgentApiKey("wrong-owner-or-kind")).resolves.toBeNull();
	});

	test("rejects a persistent key while its owner is actively banned, but allows an expired ban", async () => {
		selectedRows.mockResolvedValueOnce([
			{
				agent: { id: "agent-1", userId: "owner-1", kind: "persistent", status: "active" },
				user: { id: "owner-1", banned: true, banExpires: null },
			},
		]);
		await expect(resolveAgentApiKey("banned-owner")).resolves.toBeNull();

		selectedRows.mockResolvedValueOnce([
			{
				agent: { id: "agent-1", userId: "owner-1", kind: "persistent", status: "active" },
				user: { id: "owner-1", banned: true, banExpires: new Date("2020-01-01T00:00:00.000Z") },
			},
		]);
		await expect(resolveAgentApiKey("expired-ban")).resolves.not.toBeNull();
	});

	test("rejects Agent Auth credentials while the owner is actively banned", async () => {
		getAgentSession.mockResolvedValue({
			user: { id: "owner-1" },
			agent: { id: "agent-1", capabilityGrants: [] },
		});
		ownerRow.mockResolvedValue({ banned: true, banExpires: null });

		const app = new Hono().use("*", setupAuth).get("/", requireAuth, (c) => c.json({ ok: true }));
		expect((await app.request("/")).status).toBe(401);

		ownerRow.mockResolvedValue({ banned: true, banExpires: new Date("2020-01-01T00:00:00.000Z") });
		expect((await app.request("/")).status).toBe(200);
	});

	test("leaves Better Auth routes to the Better Auth handler", async () => {
		const app = new Hono()
			.use("*", setupAuth)
			.get("/api/auth/agent/session", (c) => c.json({ handledBy: "better-auth" }));

		const response = await app.request("/api/auth/agent/session", {
			headers: { Authorization: "Bearer single-use-agent-jwt" },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ handledBy: "better-auth" });
		expect(getSession).not.toHaveBeenCalled();
		expect(getAgentSession).not.toHaveBeenCalled();
	});

	test("reads current visibility from the durable agent row instead of the narrowed auth session", async () => {
		const principal = await resolveAgentApiKey("yle_secret");
		if (!principal) throw new Error("Expected a persistent-agent principal");

		await expect(agentIsPublic(principal.agent)).resolves.toBe(true);
		visibilityRow.mockResolvedValueOnce({ isPublic: false });
		await expect(agentIsPublic(principal.agent)).resolves.toBe(false);
		expect(visibilityRow).toHaveBeenCalledWith({
			where: { id: { eq: "agent-1" }, status: { eq: "active" } },
			columns: { isPublic: true },
		});
	});
});
