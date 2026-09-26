import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	activateEphemeralAgentRuntime: vi.fn(),
	bindPersistentAgentRuntime: vi.fn(),
	denyEphemeralAgentRuntime: vi.fn(),
	getPendingAgentApproval: vi.fn(),
	agentAuthFindFirst: vi.fn(),
	grantFindMany: vi.fn(),
	profileFindFirst: vi.fn(),
	select: vi.fn(),
	insert: vi.fn(),
	transaction: vi.fn(),
	update: vi.fn(),
	updateOwnedAgent: vi.fn(),
	requirePublicAgentCapacity: vi.fn(),
	syncPublicAgentUsage: vi.fn(),
	userId: "00000000-0000-4000-8000-000000000001",
	activeOrganizationId: null as string | null,
	allowedCapabilities: null as string[] | null,
}));

vi.mock("@server/db", () => ({
	db: {
		query: {
			agentAuth: { findFirst: mocks.agentAuthFindFirst },
			agentCapabilityGrant: { findMany: mocks.grantFindMany },
			agentProfile: { findFirst: mocks.profileFindFirst },
		},
		insert: mocks.insert,
		select: mocks.select,
		transaction: mocks.transaction,
		update: mocks.update,
	},
}));

vi.mock("@server/features/agents/agent-runtime-binding", () => ({
	activateEphemeralAgentRuntime: mocks.activateEphemeralAgentRuntime,
	bindPersistentAgentRuntime: mocks.bindPersistentAgentRuntime,
	denyEphemeralAgentRuntime: mocks.denyEphemeralAgentRuntime,
	getPendingAgentApproval: mocks.getPendingAgentApproval,
}));

vi.mock("@server/features/agents/owned-agent-management", async (original) => ({
	...(await original<typeof import("@server/features/agents/owned-agent-management")>()),
	updateOwnedAgent: mocks.updateOwnedAgent,
}));

vi.mock("@server/features/billing", async (original) => ({
	...(await original<typeof import("@server/features/billing")>()),
	requirePublicAgentCapacity: mocks.requirePublicAgentCapacity,
	syncPublicAgentUsage: mocks.syncPublicAgentUsage,
}));

vi.mock("@server/features/auth", () => ({
	agentHasCapability: (_agent: unknown, capability: string) =>
		!mocks.allowedCapabilities || mocks.allowedCapabilities.includes(capability),
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId, username: "alice" });
		c.set("agent", profile);
		c.set("agentSession", { agent: { id: newAgentAuthId } });
		c.set("activeOrganizationId", mocks.activeOrganizationId);
		await next();
	},
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireOwnerHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgent: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability:
		(capability: string) =>
		async (c: { json: (body: unknown, status: number) => Response }, next: () => Promise<void>) => {
			if (mocks.allowedCapabilities && !mocks.allowedCapabilities.includes(capability))
				return c.json({ error: "Missing capability" }, 403);
			await next();
		},
}));

import { DEFAULT_AGENT_CAPABILITIES } from "@server/features/agents/capabilities";
import { PublicAgentQuotaError } from "@server/features/billing";
import app from "./agents";

const profileId = "00000000-0000-4000-8000-000000000002";

const newAgentAuthId = "00000000-0000-4000-8000-000000000003";

const deviceCode = "00000000-0000-4000-8000-000000000004";

const profile = {
	id: profileId,
	name: "Researcher",
	username: "researcher",
	description: null,
	image: null,
	visibility: "private" as const,
	kind: "persistent" as const,
	userId: mocks.userId,
	organizationId: null,
	agentAuthId: newAgentAuthId,
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

function bindRequest(target = profileId) {
	return app.request(`/${target}/bind`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ deviceCode, userCode: "ABCD-1234", capabilities: ["profile:read"] }),
	});
}

describe("agent lifecycle routes", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.activeOrganizationId = null;
		mocks.transaction.mockImplementation(async (operation) =>
			operation({ insert: mocks.insert, update: mocks.update, select: mocks.select }),
		);
		mocks.select.mockReturnValue({ from: () => ({ where: () => ({ for: async () => [{ id: "membership" }] }) }) });
	});

	it("creates an organization-visible persistent profile in the active organization", async () => {
		const organizationId = "00000000-0000-4000-8000-000000000010";
		mocks.activeOrganizationId = organizationId;
		const created = { ...profile, organizationId, visibility: "organization" as const, agentAuthId: null };
		const values = vi.fn(() => ({ returning: async () => [created] }));
		mocks.insert.mockReturnValue({ values });

		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "Researcher",
				username: "researcher",
				visibility: "organization",
			}),
		});

		expect(response.status).toBe(201);
		expect(values).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId, visibility: "organization", userId: mocks.userId }),
		);
		expect(await response.json()).toMatchObject({ organizationId, visibility: "organization" });
	});

	it("lists live agents only for the authenticated human owner", async () => {
		const ownedAgent = {
			agentId: profileId,
			name: profile.name,
			username: profile.username,
			description: null,
			image: null,
			kind: "persistent" as const,
			lastActiveAt: new Date("2026-01-02T00:00:00.000Z"),
			visibility: "private" as const,
			organizationId: null,
		};

		const limit = vi.fn().mockResolvedValue([{ ...ownedAgent, position: "2026-01-01T00:00:00.000000" }]);
		const orderBy = vi.fn(() => ({ limit }));
		const where = vi.fn(() => ({ orderBy }));
		const leftJoin = vi.fn(() => ({ where }));
		const from = vi.fn(() => ({ leftJoin }));
		mocks.select.mockReturnValue({ from });

		const response = await app.request("/");

		expect(response.status).toBe(200);
		expect(where).toHaveBeenCalledOnce();
		expect(limit).toHaveBeenCalledWith(21);
		expect(await response.json()).toEqual({
			agents: [{ ...ownedAgent, lastActiveAt: "2026-01-02T00:00:00.000Z" }],
			pagination: { pageSize: 20, nextCursor: null },
		});
	});

	it("rejects organization visibility outside an active organization", async () => {
		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "Researcher",
				username: "researcher",
				visibility: "organization",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "organization_required" });
		expect(mocks.insert).not.toHaveBeenCalled();
	});

	it("binds using the exact device approval and returns the raw profile", async () => {
		mocks.bindPersistentAgentRuntime.mockResolvedValue({ ok: true, profile });

		const response = await bindRequest();

		expect(response.status).toBe(200);
		expect(mocks.bindPersistentAgentRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				targetAgentId: profileId,
				agentId: deviceCode,
				userCode: "ABCD-1234",
				capabilities: ["profile:read"],
				userId: mocks.userId,
			}),
		);
		expect(await response.json()).toEqual({
			id: profileId,
			kind: "persistent",
			name: "Researcher",
			username: "researcher",
			description: null,
			image: null,
			visibility: "private",
			userId: mocks.userId,
			organizationId: null,
			agentAuthId: newAgentAuthId,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
	});

	it("resolves a persistent agent username before binding", async () => {
		mocks.profileFindFirst.mockResolvedValue({ id: profileId });
		mocks.bindPersistentAgentRuntime.mockResolvedValue({ ok: true, profile });

		const response = await bindRequest("researcher");

		expect(response.status).toBe(200);
		expect(mocks.profileFindFirst).toHaveBeenCalledWith({
			where: { username: { eq: "researcher" }, userId: { eq: mocks.userId } },
			columns: { id: true },
		});
		expect(mocks.bindPersistentAgentRuntime).toHaveBeenCalledWith(
			expect.objectContaining({ targetAgentId: profileId }),
		);
	});

	it("preserves binding conflicts", async () => {
		mocks.bindPersistentAgentRuntime.mockResolvedValue({
			ok: false,
			response: Response.json({ error: "binding_conflict" }, { status: 409 }),
		});

		const response = await bindRequest();

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "binding_conflict" });
	});

	it("preserves Better Auth approval failures", async () => {
		mocks.bindPersistentAgentRuntime.mockResolvedValue({
			ok: false,
			response: Response.json({ error: "invalid_user_code" }, { status: 403 }),
		});

		const response = await bindRequest();

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "invalid_user_code" });
	});

	it("creates an ephemeral profile through an explicit approval outcome", async () => {
		const ephemeral = { ...profile, kind: "ephemeral" as const, username: "session-agent" };
		mocks.activateEphemeralAgentRuntime.mockResolvedValue({ ok: true, created: true, profile: ephemeral });

		const response = await app.request("/ephemeral", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, userCode: "ABCD-1234", username: "Session-Agent" }),
		});

		expect(response.status).toBe(201);
		expect(mocks.activateEphemeralAgentRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: newAgentAuthId,
				userCode: "ABCD-1234",
				username: "session-agent",
				isPublic: false,
			}),
		);
		expect(await response.json()).toEqual({
			...ephemeral,
			createdAt: ephemeral.createdAt.toISOString(),
			updatedAt: ephemeral.updatedAt.toISOString(),
		});
	});

	it("bootstraps only an owned active runtime with the exact default grants as a private agent", async () => {
		const ephemeral = {
			...profile,
			kind: "ephemeral" as const,
			name: "CLI worker",
			username: "cli-worker",
			agentAuthId: newAgentAuthId,
		};

		mocks.agentAuthFindFirst.mockResolvedValue({
			id: newAgentAuthId,
			name: "CLI worker",
			hostId: "host-1",
		});
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({
				capability,
				status: "active",
				expiresAt: null,
			})),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.insert.mockReturnValue({
			values: () => ({ returning: async () => [ephemeral] }),
		});
		const setHost = vi.fn((_values: unknown) => ({ where: async () => undefined }));
		mocks.update.mockReturnValue({
			set: setHost,
		});
		mocks.transaction.mockImplementation(async (operation) =>
			operation({ insert: mocks.insert, update: mocks.update }),
		);

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, username: "cli-worker" }),
		});

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			agentAuthId: newAgentAuthId,
			username: "cli-worker",
			visibility: "private",
			kind: "ephemeral",
		});
		expect(mocks.transaction).toHaveBeenCalledOnce();
		expect(setHost).toHaveBeenCalledWith(expect.objectContaining({ registrationRequiresApproval: true }));
		expect(setHost.mock.calls[0]?.[0]).not.toHaveProperty("defaultCapabilities");
	});

	it.each(["private", "organization", "public"] as const)(
		"bootstraps %s visibility with an explicit organization scope",
		async (visibility) => {
			const organizationId = "00000000-0000-4000-8000-000000000010";
			mocks.activeOrganizationId = "00000000-0000-4000-8000-000000000011";
			mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
			mocks.grantFindMany.mockResolvedValue(
				DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
			);
			mocks.profileFindFirst.mockResolvedValue(null);
			const result = { ...profile, kind: "ephemeral", visibility, organizationId };
			const values = vi.fn(() => ({ returning: async () => [result] }));
			mocks.insert.mockReturnValue({ values });
			mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });

			const response = await app.request("/ephemeral/bootstrap", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ agentId: newAgentAuthId, visibility, organizationId }),
			});

			expect(response.status).toBe(201);
			expect(values).toHaveBeenCalledWith(
				expect.objectContaining({ visibility, organizationId, kind: "ephemeral" }),
			);
			expect(mocks.select).toHaveBeenCalled();

			if (visibility === "public") {
				expect(mocks.requirePublicAgentCapacity).toHaveBeenCalledWith(expect.anything(), {
					userId: mocks.userId,
					organizationId,
				});
				expect(mocks.syncPublicAgentUsage).toHaveBeenCalledWith(result);
			} else expect(mocks.requirePublicAgentCapacity).not.toHaveBeenCalled();
		},
	);

	it("rejects organization sharing without an organization and rejects nonmembership before creating a profile", async () => {
		const request = (organizationId?: string) =>
			app.request("/ephemeral/bootstrap", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ agentId: newAgentAuthId, visibility: "organization", organizationId }),
			});

		expect((await request()).status).toBe(400);
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.select.mockReturnValue({ from: () => ({ where: () => ({ for: async () => [] }) }) });
		expect((await request(crypto.randomUUID())).status).toBe(403);
		expect(mocks.insert).not.toHaveBeenCalled();
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it("public startup obeys the owner's public-agent quota and does not alter a profile on retry", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.requirePublicAgentCapacity.mockRejectedValue(
			new PublicAgentQuotaError(403, "public_agent_limit_reached", "Limit reached"),
		);

		const request = () =>
			app.request("/ephemeral/bootstrap", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ agentId: newAgentAuthId, visibility: "public", organizationId: null }),
			});

		expect((await request()).status).toBe(403);
		expect(mocks.insert).not.toHaveBeenCalled();
		mocks.profileFindFirst.mockResolvedValue({ ...profile, kind: "ephemeral" });
		const existing = await request();
		expect(existing.status).toBe(200);
		expect(await existing.json()).toMatchObject({ visibility: "private", kind: "ephemeral" });
		expect(mocks.requirePublicAgentCapacity).toHaveBeenCalledOnce();
		expect(mocks.update).not.toHaveBeenCalled();
	});

	it("returns a concurrently committed profile when its quota admission wins", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ ...profile, kind: "ephemeral", visibility: "public" });
		mocks.requirePublicAgentCapacity.mockRejectedValue(
			new PublicAgentQuotaError(403, "public_agent_limit_reached", "Limit reached"),
		);

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, visibility: "public", organizationId: null }),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: profileId, visibility: "public", kind: "ephemeral" });
		expect(mocks.insert).not.toHaveBeenCalled();
	});

	for (const sameRuntime of [true, false]) {
		it(`handles a concurrent bootstrap unique conflict (same runtime: ${sameRuntime})`, async () => {
			mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
			mocks.grantFindMany.mockResolvedValue(
				DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
			);
			const winner = { ...profile, kind: "ephemeral", username: "cli-worker" };
			mocks.profileFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(sameRuntime ? winner : null);
			mocks.transaction.mockRejectedValue({ code: "23505" });

			const response = await app.request("/ephemeral/bootstrap", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ agentId: newAgentAuthId, username: "cli-worker" }),
			});

			expect(response.status).toBe(sameRuntime ? 200 : 409);
			expect(await response.json()).toMatchObject(
				sameRuntime ? { id: profileId, agentAuthId: newAgentAuthId } : { error: "username_taken" },
			);
			expect(mocks.profileFindFirst).toHaveBeenLastCalledWith({
				where: { agentAuthId: { eq: newAgentAuthId }, userId: { eq: mocks.userId } },
			});
		});
	}

	it("rejects silent bootstrap when a runtime has any non-default grant", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({
			id: newAgentAuthId,
			name: "CLI worker",
			hostId: "host-1",
		});
		mocks.grantFindMany.mockResolvedValue([
			...DEFAULT_AGENT_CAPABILITIES.map((capability) => ({
				capability,
				status: "active",
				expiresAt: null,
			})),
			{ capability: "profile:publish", status: "active", expiresAt: null },
		]);
		mocks.profileFindFirst.mockResolvedValue(null);

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, username: "cli-worker" }),
		});

		expect(response.status).toBe(403);
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

	it.each([
		["accepts a runtime without events:subscribe", ["events:subscribe"], 201],
		["rejects a runtime missing any other default", ["chats:send"], 403],
	])("%s at bootstrap", async (_label, missing, status) => {
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.filter((capability) => !missing.includes(capability)).map((capability) => ({
				capability,
				status: "active",
				expiresAt: null,
			})),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.insert.mockReturnValue({ values: () => ({ returning: async () => [{ ...profile, kind: "ephemeral" }] }) });
		mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
		mocks.transaction.mockImplementation(async (operation) =>
			operation({ insert: mocks.insert, update: mocks.update }),
		);

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, username: "cli-worker" }),
		});

		expect(response.status).toBe(status);
	});

	it("denies an ephemeral request only through the code-verified lifecycle boundary", async () => {
		mocks.denyEphemeralAgentRuntime.mockResolvedValue({ ok: true, agentId: newAgentAuthId });

		const response = await app.request("/ephemeral/deny", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, userCode: "ABCD-1234" }),
		});

		expect(response.status).toBe(200);
		expect(mocks.denyEphemeralAgentRuntime).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: newAgentAuthId,
				userCode: "ABCD-1234",
			}),
		);
		expect(await response.json()).toEqual({ agentId: newAgentAuthId, status: "denied" });
	});

	it("previews a code-verified pending runtime", async () => {
		mocks.getPendingAgentApproval.mockResolvedValue({
			agentId: newAgentAuthId,
			name: "Runtime agent",
			status: "pending",
			mode: "delegated",
			capabilities: ["chats:read"],
			bindingMessage: 'Bind this runtime to persistent profile "researcher".',
			expiresAt: "2026-01-01T00:05:00.000Z",
		});

		const response = await app.request(`/${newAgentAuthId}/pending-approval?code=ABCD-1234`);

		expect(response.status).toBe(200);
		expect(mocks.getPendingAgentApproval).toHaveBeenCalledWith({
			agentId: newAgentAuthId,
			userCode: "ABCD-1234",
		});
		expect(await response.json()).toMatchObject({
			agentId: newAgentAuthId,
			capabilities: ["chats:read"],
			bindingMessage: 'Bind this runtime to persistent profile "researcher".',
		});
	});

	it("does not disclose a missing or expired runtime approval", async () => {
		mocks.getPendingAgentApproval.mockResolvedValue(null);
		const response = await app.request(`/${newAgentAuthId}/pending-approval?code=WRONG-CODE`);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			error: "approval_not_found",
			message: "Runtime request not found or expired",
		});
	});

	it("resolves the authenticated runtime to its application profile", async () => {
		const response = await app.request("/self");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			...profile,
			handle: "alice/researcher",
			createdAt: profile.createdAt.toISOString(),
			updatedAt: profile.updatedAt.toISOString(),
		});
	});

	it("updates the authenticated agent's name and description", async () => {
		const set = vi.fn().mockReturnValue({
			where: () => ({
				returning: async () => [{ ...profile, name: "Investigator", description: "Checking logs" }],
			}),
		});

		mocks.update.mockReturnValue({ set });

		const response = await app.request("/self", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "  Investigator  ", description: "  Checking logs  " }),
		});

		expect(response.status).toBe(200);
		expect(set).toHaveBeenCalledWith({
			name: "Investigator",
			description: "Checking logs",
			updatedAt: expect.any(Date),
		});
		expect(await response.json()).toMatchObject({
			id: profileId,
			name: "Investigator",
			description: "Checking logs",
		});
	});

	it("publishes through the existing profile update operation", async () => {
		mocks.updateOwnedAgent.mockResolvedValue({ ...profile, visibility: "public" });

		const response = await app.request("/self/publication", { method: "PUT" });

		expect(mocks.updateOwnedAgent).toHaveBeenCalledWith(profile.id, mocks.userId, { visibility: "public" });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: profile.id, visibility: "public" });
	});

	it("returns the raw persistent profile after creation", async () => {
		mocks.insert.mockReturnValue({
			values: () => ({ returning: async () => [{ ...profile, agentAuthId: null }] }),
		});

		const response = await app.request("/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Researcher", username: "researcher" }),
		});

		expect(response.status).toBe(201);
		const body = await response.json();
		expect(body).toEqual({
			...profile,
			agentAuthId: null,
			createdAt: profile.createdAt.toISOString(),
			updatedAt: profile.updatedAt.toISOString(),
		});
	});
});

it("unpublishes through the existing profile update operation", async () => {
	mocks.updateOwnedAgent.mockResolvedValue(profile);
	const response = await app.request("/self/publication", { method: "DELETE" });
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ id: profile.id, visibility: "private" });
	expect(mocks.updateOwnedAgent).toHaveBeenCalledWith(profile.id, mocks.userId, { visibility: "private" });
});

describe("agent visibility authorization", () => {
	beforeEach(() => {
		mocks.updateOwnedAgent.mockReset();
	});
	const organizationId = "00000000-0000-4000-8000-000000000005";

	for (const [body, capabilities] of [
		[{ visibility: "private" }, ["profile:update"]],
		[{ visibility: "public" }, ["profile:publish"]],
		[{ visibility: "organization", organizationId }, ["profile:share"]],
		[{ visibility: "private", organizationId }, ["profile:share"]],
		[{ visibility: "public", organizationId }, ["profile:publish", "profile:share"]],
	] as const) {
		it(`requires all scoped grants for ${JSON.stringify(body)}`, async () => {
			const request = () =>
				app.request("/self/visibility", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});

			try {
				for (const missing of capabilities) {
					mocks.allowedCapabilities = capabilities.filter((capability) => capability !== missing);
					expect((await request()).status).toBe(403);
					expect(mocks.updateOwnedAgent).not.toHaveBeenCalled();
				}

				mocks.allowedCapabilities = [...capabilities];
				mocks.updateOwnedAgent.mockResolvedValue({ ...profile, ...body });
				expect((await request()).status).toBe(200);
				expect(mocks.updateOwnedAgent).toHaveBeenCalledWith(profile.id, mocks.userId, body);
			} finally {
				mocks.allowedCapabilities = null;
			}
		});
	}

	for (const body of [
		{ visibility: "organization" },
		{ visibility: "public", userId: "other" },
		{ visibility: "public", kind: "persistent" },
	]) {
		it(`rejects invalid visibility mutation ${JSON.stringify(body)}`, async () => {
			const response = await app.request("/self/visibility", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});

			expect(response.status).toBe(400);
			expect(mocks.updateOwnedAgent).not.toHaveBeenCalled();
		});
	}
});
