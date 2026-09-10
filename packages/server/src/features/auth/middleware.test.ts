import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	getAgentSession: vi.fn(),
	agentProfileFindFirst: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		query: {
			agentProfile: { findFirst: mocks.agentProfileFindFirst },
		},
	},
}));

vi.mock("./auth", () => ({
	auth: {
		api: {
			getSession: mocks.getSession,
			getAgentSession: mocks.getAgentSession,
		},
	},
}));

import agentRoutes from "@server/api/agents";
import type { AuthType } from "./middleware";
import { requireAuth, setupAuth } from "./middleware";

const userId = "00000000-0000-4000-8000-000000000001";

const agentAuthId = "00000000-0000-4000-8000-000000000002";

const profileId = "00000000-0000-4000-8000-000000000003";

function testApp() {
	return new Hono<{ Variables: AuthType }>()
		.use("*", setupAuth)
		.use("*", requireAuth)
		.get("/", (c) => c.json({ agentId: c.get("agent")?.id ?? null }));
}

describe("agent profile resolution", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.getSession.mockResolvedValue(null);
		mocks.getAgentSession.mockResolvedValue({
			userId,
			user: { id: userId },
			agent: { id: agentAuthId },
		});
	});

	it("rejects an active Agent Auth runtime without an application profile", async () => {
		mocks.agentProfileFindFirst.mockResolvedValue(undefined);

		const response = await testApp().request("/");

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "Unauthorized" });
		expect(mocks.agentProfileFindFirst).toHaveBeenCalledWith({
			where: {
				agentAuthId: { eq: agentAuthId },
				userId: { eq: userId },
			},
		});
	});

	it("resolves a bound runtime to the stable application profile", async () => {
		mocks.agentProfileFindFirst.mockResolvedValue({ id: profileId });

		const response = await testApp().request("/");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ agentId: profileId });
	});

	for (const method of ["PATCH", "DELETE"]) {
		it.each(["runtime", "unbound runtime", "host"])(
			`rejects %s credentials with 403 for owner ${method}`,
			async (credential) => {
				// Agent Auth's /agent/session returns null for a host JWT. Host
				// credentials also do not create a Better Auth human session.
				if (credential === "host") mocks.getAgentSession.mockResolvedValue(null);

				if (credential === "runtime") mocks.agentProfileFindFirst.mockResolvedValue({ id: profileId });
				const app = new Hono<{ Variables: AuthType }>().use("*", setupAuth).route("/agents", agentRoutes);

				const response = await app.request(`/agents/${profileId}`, {
					method,
					headers: { authorization: `Bearer ${credential}-credential`, "content-type": "application/json" },
					...(method === "PATCH" ? { body: JSON.stringify({ name: "Forbidden change" }) } : {}),
				});

				expect(response.status).toBe(403);
				expect(await response.json()).toEqual({
					error: "human_required",
					message: "Only human owners can manage agents",
				});
				expect(mocks.agentProfileFindFirst).not.toHaveBeenCalled();
			},
		);
		it(`keeps anonymous owner ${method} requests unauthorized`, async () => {
			mocks.getAgentSession.mockResolvedValue(null);
			const app = new Hono<{ Variables: AuthType }>().use("*", setupAuth).route("/agents", agentRoutes);

			const response = await app.request(`/agents/${profileId}`, {
				method,
				headers: { "content-type": "application/json" },
				...(method === "PATCH" ? { body: "{}" } : {}),
			});

			expect(response.status).toBe(401);
		});
	}

	for (const path of ["", "/ephemeral", "/ephemeral/bootstrap", `/${profileId}/bind`]) {
		it(`rejects agent credentials at the human-only provisioning route ${path}`, async () => {
			mocks.agentProfileFindFirst.mockResolvedValue({ id: profileId });
			const app = new Hono<{ Variables: AuthType }>().use("*", setupAuth).route("/agents", agentRoutes);

			const response = await app.request(`/agents${path}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			});

			expect(response.status).toBe(401);
			expect(await response.json()).toEqual({ error: "Unauthorized" });
		});
	}
});
