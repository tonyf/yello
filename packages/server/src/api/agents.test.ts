import { reject } from "@server/http/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	activateEphemeralAgentRuntime: vi.fn(),
	bindPersistentAgentRuntime: vi.fn(),
	denyEphemeralAgentRuntime: vi.fn(),
	getPendingAgentApproval: vi.fn(),
	agentAuthFindFirst: vi.fn(),
	grantFindMany: vi.fn(),
	profileFindFirst: vi.fn(),
	findSwarm: vi.fn(),
	enrollSwarmMember: vi.fn(),
	insert: vi.fn(),
	transaction: vi.fn(),
	update: vi.fn(),
	userId: "00000000-0000-4000-8000-000000000001",
	activeOrganizationId: null as string | null,
}));

vi.mock("@server/db", () => ({
	db: {
		query: {
			agentAuth: { findFirst: mocks.agentAuthFindFirst },
			agentCapabilityGrant: { findMany: mocks.grantFindMany },
			agentProfile: { findFirst: mocks.profileFindFirst },
		},
		insert: mocks.insert,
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

vi.mock("@server/features/swarms/swarms", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/swarms/swarms")>()),
	findSwarm: mocks.findSwarm,
	enrollSwarmMember: mocks.enrollSwarmMember,
}));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId });
		c.set("agent", profile);
		c.set("agentSession", { agent: { id: newAgentAuthId } });
		c.set("activeOrganizationId", mocks.activeOrganizationId);
		await next();
	},
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgent: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

import { DEFAULT_AGENT_CAPABILITIES } from "@server/features/agents/capabilities";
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

/** Transaction handle whose username lookup finds no collision. */
function transactionHandle() {
	return {
		insert: mocks.insert,
		update: mocks.update,
		query: { agentProfile: { findFirst: async () => null } },
	};
}

function bindRequest(target = profileId) {
	return app.request(`/${target}/bind`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ deviceCode, userCode: "ABCD-1234", owner: "alice", capabilities: ["profile:read"] }),
	});
}

describe("agent lifecycle routes", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.activeOrganizationId = null;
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
				owner: "alice",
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
			username: newAgentAuthId.replaceAll("-", ""),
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
		mocks.update.mockReturnValue({
			set: () => ({ where: async () => undefined }),
		});
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle()));

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId }),
		});

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			agentAuthId: newAgentAuthId,
			visibility: "private",
			kind: "ephemeral",
			membership: null,
		});
		expect(mocks.transaction).toHaveBeenCalledOnce();
		expect(mocks.enrollSwarmMember).not.toHaveBeenCalled();
	});

	it("returns the winning profile when concurrent bootstrap requests collide on the runtime", async () => {
		const existing = {
			...profile,
			kind: "ephemeral" as const,
			agentAuthId: newAgentAuthId,
		};
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
		const collision = Object.assign(new Error("duplicate runtime"), { code: "23505" });
		mocks.insert.mockReturnValue({
			values: () => ({
				returning: async () => {
					throw collision;
				},
			}),
		});
		mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle()));

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId }),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: profileId, agentAuthId: newAgentAuthId, membership: null });
	});

	it("generates the ephemeral username from the requested display name", async () => {
		const values = vi.fn().mockReturnValue({ returning: async () => [{ ...profile, kind: "ephemeral" }] });
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.insert.mockReturnValue({ values });
		mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle()));

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, name: "Checkout Investigator" }),
		});

		expect(response.status).toBe(201);
		expect(values).toHaveBeenCalledWith(
			expect.objectContaining({
				name: "Checkout Investigator",
				username: expect.stringMatching(/^checkout-investigator-[a-z2-9]{4}$/),
			}),
		);
	});

	it("enrolls a bootstrapped worker in the requested swarm inside the transaction", async () => {
		const swarmId = "00000000-0000-4000-8000-000000000010";
		const swarm = { id: swarmId, ownerUserId: mocks.userId, name: "checkout-fix", status: "active", members: [] };
		const member = {
			swarmId,
			agentProfileId: profileId,
			role: "parser",
			kind: "worker" as const,
			status: "active" as const,
			createdBySwarm: true,
			joinedAt: new Date("2026-01-02T00:00:00.000Z"),
		};
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.findSwarm.mockResolvedValue(swarm);
		mocks.insert.mockReturnValue({
			values: () => ({ returning: async () => [{ ...profile, kind: "ephemeral" }] }),
		});
		mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle()));
		mocks.enrollSwarmMember.mockResolvedValue({ member, created: true });

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, name: "Parser", swarm: { id: swarmId, role: "parser" } }),
		});

		expect(response.status).toBe(201);
		expect(mocks.enrollSwarmMember).toHaveBeenCalledWith(expect.anything(), swarm, [], {
			agentProfileId: profileId,
			role: "parser",
			kind: "worker",
			createdBySwarm: true,
		});
		expect(await response.json()).toMatchObject({
			membership: { swarmId, role: "parser", kind: "worker", createdBySwarm: true },
		});
	});

	it("rolls back bootstrap when swarm enrollment is rejected", async () => {
		const swarmId = "00000000-0000-4000-8000-000000000010";
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue(
			DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active", expiresAt: null })),
		);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.findSwarm.mockResolvedValue({
			id: swarmId,
			ownerUserId: mocks.userId,
			name: "x",
			status: "active",
			members: [],
		});
		mocks.insert.mockReturnValue({
			values: () => ({ returning: async () => [{ ...profile, kind: "ephemeral" }] }),
		});
		mocks.update.mockReturnValue({ set: () => ({ where: async () => undefined }) });
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle()));
		mocks.enrollSwarmMember.mockImplementation(() =>
			reject(409, "swarm_member_conflict", "The role is taken or the agent is already a worker elsewhere"),
		);

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentId: newAgentAuthId, swarm: { id: swarmId, role: "parser" } }),
		});

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "swarm_member_conflict",
			message: "The role is taken or the agent is already a worker elsewhere",
		});
	});

	it("rejects bootstrap into a swarm the human does not own", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({ id: newAgentAuthId, name: "CLI worker", hostId: "host-1" });
		mocks.grantFindMany.mockResolvedValue([]);
		mocks.profileFindFirst.mockResolvedValue(null);
		mocks.findSwarm.mockResolvedValue(null);

		const response = await app.request("/ephemeral/bootstrap", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				agentId: newAgentAuthId,
				swarm: { id: "00000000-0000-4000-8000-000000000010", role: "parser" },
			}),
		});

		expect(response.status).toBe(404);
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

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
			body: JSON.stringify({ agentId: newAgentAuthId }),
		});

		expect(response.status).toBe(403);
		expect(mocks.transaction).not.toHaveBeenCalled();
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

	it("resolves the authenticated runtime to its profile, handle, and swarm memberships", async () => {
		mocks.profileFindFirst.mockResolvedValue({
			id: profileId,
			user: { id: mocks.userId, username: "tony" },
			swarmMemberships: [
				{
					swarm: { id: "00000000-0000-4000-8000-000000000010", name: "checkout-fix", status: "active" },
					role: "orchestrator",
					kind: "orchestrator",
				},
			],
		});

		const response = await app.request("/self");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			...profile,
			createdAt: profile.createdAt.toISOString(),
			updatedAt: profile.updatedAt.toISOString(),
			handle: "tony/researcher",
			swarms: [
				{
					id: "00000000-0000-4000-8000-000000000010",
					name: "checkout-fix",
					status: "active",
					role: "orchestrator",
					kind: "orchestrator",
				},
			],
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

	it("publishes only the authenticated agent profile selected by middleware", async () => {
		mocks.update.mockReturnValue({
			set: () => ({
				where: () => ({ returning: async () => [{ ...profile, visibility: "public" }] }),
			}),
		});

		const response = await app.request("/self/publication", { method: "PUT" });

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ id: profileId, visibility: "public" });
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
