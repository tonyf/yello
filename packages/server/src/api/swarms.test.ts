import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	createSwarm: vi.fn(),
	endSwarm: vi.fn(),
	enrollSwarmMember: vi.fn(),
	findSwarmMember: vi.fn(),
	listSwarmMembers: vi.fn(),
	loadSwarmForCaller: vi.fn(),
	removeSwarmMember: vi.fn(),
	swarmsForAgent: vi.fn(),
	swarmsForOwner: vi.fn(),
	userId: "00000000-0000-4000-8000-000000000001",
	agent: null as Record<string, unknown> | null,
	grants: ["swarms:read", "swarms:manage"] as string[],
}));

// The real feature module imports the database client; the routes under test only use its pure helpers.
vi.mock("@server/db", () => ({ db: {} }));

vi.mock("@server/features/swarms/swarms", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@server/features/swarms/swarms")>();
	return {
		canManageSwarm: actual.canManageSwarm,
		toMembership: actual.toMembership,
		createSwarm: mocks.createSwarm,
		endSwarm: mocks.endSwarm,
		enrollSwarmMember: mocks.enrollSwarmMember,
		findSwarmMember: mocks.findSwarmMember,
		listSwarmMembers: mocks.listSwarmMembers,
		loadSwarmForCaller: mocks.loadSwarmForCaller,
		removeSwarmMember: mocks.removeSwarmMember,
		swarmsForAgent: mocks.swarmsForAgent,
		swarmsForOwner: mocks.swarmsForOwner,
	};
});

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId });
		c.set("agent", mocks.agent);
		c.set(
			"agentSession",
			mocks.agent
				? {
						agent: {
							id: "runtime-1",
							capabilityGrants: mocks.grants.map((capability) => ({ capability, status: "active" })),
						},
					}
				: null,
		);
		c.set("activeOrganizationId", null);
		await next();
	},
	requireAgentCapability:
		(capability: string) => async (c: { get: (key: string) => unknown }, next: () => Promise<void>) => {
			if (c.get("agentSession") && !mocks.grants.includes(capability)) {
				return Response.json({ error: `Requires capability ${capability}` }, { status: 403 });
			}
			await next();
		},
	agentHasCapability: (
		agent: { capabilityGrants: Array<{ capability: string; status: string }> },
		capability: string,
	) => agent.capabilityGrants.some((grant) => grant.status === "active" && grant.capability === capability),
}));

import app from "./swarms";

const swarmId = "00000000-0000-4000-8000-000000000010";
const orchestratorId = "00000000-0000-4000-8000-000000000002";
const workerId = "00000000-0000-4000-8000-000000000003";
const joinedAt = new Date("2026-01-02T00:00:00.000Z");

const swarm = {
	id: swarmId,
	ownerUserId: mocks.userId,
	name: "checkout-fix",
	status: "active" as const,
	createdBy: orchestratorId,
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	updatedAt: new Date("2026-01-01T00:00:00.000Z"),
	endedAt: null,
};

function member(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		id: "00000000-0000-4000-8000-000000000020",
		swarmId,
		agentProfileId: orchestratorId,
		ownerUserId: mocks.userId,
		kind: "orchestrator" as const,
		role: "orchestrator",
		createdBySwarm: false,
		status: "active" as const,
		joinedAt,
		removedAt: null,
		...overrides,
	};
}

const orchestratorAgent = { id: orchestratorId, userId: mocks.userId, username: "orchestrator-k7q2" };
const workerAgent = { id: workerId, userId: mocks.userId, username: "parser-x9q2" };

function json(path: string, method: string, body?: unknown) {
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

describe("swarm routes", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.agent = orchestratorAgent;
		mocks.grants = ["swarms:read", "swarms:manage"];
		mocks.listSwarmMembers.mockResolvedValue([]);
	});

	it("creates a swarm and enrolls the agent caller as orchestrator", async () => {
		mocks.createSwarm.mockResolvedValue({ ok: true, swarm, membership: member() });

		const response = await json("/", "POST", { name: "checkout-fix" });

		expect(response.status).toBe(201);
		expect(mocks.createSwarm).toHaveBeenCalledWith({
			ownerUserId: mocks.userId,
			name: "checkout-fix",
			creator: orchestratorAgent,
		});
		expect(await response.json()).toMatchObject({
			swarm: { id: swarmId, name: "checkout-fix" },
			membership: { role: "orchestrator", kind: "orchestrator", joinedAt: joinedAt.toISOString() },
		});
	});

	it("reports a name clash from the feature layer", async () => {
		mocks.createSwarm.mockResolvedValue({
			ok: false,
			error: "swarm_name_taken",
			message: "An active swarm with this name already exists",
			status: 409,
		});

		const response = await json("/", "POST", { name: "checkout-fix" });

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "swarm_name_taken",
			message: "An active swarm with this name already exists",
		});
	});

	it("rejects invalid swarm names before reaching the feature layer", async () => {
		const response = await json("/", "POST", { name: "Checkout Fix!" });

		expect(response.status).toBe(400);
		expect(mocks.createSwarm).not.toHaveBeenCalled();
	});

	it("requires swarms:manage to create", async () => {
		mocks.grants = ["swarms:read"];

		const response = await json("/", "POST", {});

		expect(response.status).toBe(403);
		expect(mocks.createSwarm).not.toHaveBeenCalled();
	});

	it("lists an agent's swarms through its memberships and a human's through ownership", async () => {
		mocks.swarmsForAgent.mockResolvedValue([{ swarm, membership: member() }]);
		const agentResponse = await json("/", "GET");
		expect(agentResponse.status).toBe(200);
		expect(await agentResponse.json()).toMatchObject({
			swarms: [{ swarm: { id: swarmId }, membership: { role: "orchestrator" } }],
		});
		expect(mocks.swarmsForAgent).toHaveBeenCalledWith(orchestratorId, "active");

		mocks.agent = null;
		mocks.swarmsForOwner.mockResolvedValue([{ swarm, membership: null }]);
		const humanResponse = await json("/?status=all", "GET");
		expect(humanResponse.status).toBe(200);
		expect(await humanResponse.json()).toMatchObject({ swarms: [{ swarm: { id: swarmId }, membership: null }] });
		expect(mocks.swarmsForOwner).toHaveBeenCalledWith(mocks.userId, "all");
	});

	it("returns members for a swarm the caller can see", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue({ ok: true, swarm, membership: member() });
		mocks.listSwarmMembers.mockResolvedValue([
			{
				agentProfileId: workerId,
				handle: "tony/parser-x9q2",
				username: "parser-x9q2",
				name: "Parser",
				description: null,
				role: "parser",
				kind: "worker",
				status: "active",
				createdBySwarm: true,
				joinedAt: joinedAt.toISOString(),
				retiredAt: null,
			},
		]);

		const response = await json(`/${swarmId}/members`, "GET");

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			swarm: { id: swarmId },
			members: [{ handle: "tony/parser-x9q2", role: "parser" }],
		});
	});

	it("hides swarms the caller cannot see", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue({
			ok: false,
			error: "swarm_not_found",
			message: "Swarm not found",
			status: 404,
		});

		const response = await json(`/${swarmId}`, "GET");

		expect(response.status).toBe(404);
	});

	it("lets an orchestrator enroll an existing agent and returns its member view", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue({ ok: true, swarm, membership: member() });
		mocks.enrollSwarmMember.mockResolvedValue({
			ok: true,
			member: member({ agentProfileId: workerId, kind: "worker", role: "tester" }),
			created: true,
		});
		mocks.listSwarmMembers.mockResolvedValue([
			{ agentProfileId: orchestratorId, handle: "tony/orchestrator-k7q2", role: "orchestrator" },
			{ agentProfileId: workerId, handle: "tony/front-desk", role: "tester" },
		]);

		const response = await json(`/${swarmId}/members`, "POST", { agentProfileId: workerId, role: "tester" });

		expect(response.status).toBe(201);
		expect(mocks.enrollSwarmMember).toHaveBeenCalledWith({
			swarm,
			agentProfileId: workerId,
			role: "tester",
			kind: "worker",
			createdBySwarm: false,
		});
		expect(await response.json()).toEqual({
			member: { agentProfileId: workerId, handle: "tony/front-desk", role: "tester" },
			created: true,
		});
	});

	it("refuses enrollment from a worker", async () => {
		mocks.agent = workerAgent;
		mocks.loadSwarmForCaller.mockResolvedValue({
			ok: true,
			swarm,
			membership: member({ agentProfileId: workerId, kind: "worker", role: "parser" }),
		});

		const response = await json(`/${swarmId}/members`, "POST", { agentProfileId: orchestratorId, role: "x" });

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "not_swarm_orchestrator" });
		expect(mocks.enrollSwarmMember).not.toHaveBeenCalled();
	});

	it("lets a worker leave with only swarms:read", async () => {
		mocks.agent = workerAgent;
		mocks.grants = ["swarms:read"];
		const membership = member({ agentProfileId: workerId, kind: "worker", role: "parser", createdBySwarm: true });
		mocks.loadSwarmForCaller.mockResolvedValue({ ok: true, swarm, membership });
		mocks.removeSwarmMember.mockResolvedValue({ runtimeRevoked: true });

		const response = await json(`/${swarmId}/members/${workerId}`, "DELETE");

		expect(response.status).toBe(200);
		expect(mocks.removeSwarmMember).toHaveBeenCalledWith(membership, "left");
		expect(await response.json()).toEqual({
			swarmId,
			agentProfileId: workerId,
			status: "left",
			runtimeRevoked: true,
		});
	});

	it("requires swarms:manage for an orchestrator to remove another member", async () => {
		mocks.grants = ["swarms:read"];
		mocks.loadSwarmForCaller.mockResolvedValue({ ok: true, swarm, membership: member() });

		const response = await json(`/${swarmId}/members/${workerId}`, "DELETE");

		expect(response.status).toBe(403);
		expect(mocks.removeSwarmMember).not.toHaveBeenCalled();
	});

	it("removes another member as an orchestrator", async () => {
		const target = member({ agentProfileId: workerId, kind: "worker", role: "parser", createdBySwarm: true });
		mocks.loadSwarmForCaller.mockResolvedValue({ ok: true, swarm, membership: member() });
		mocks.findSwarmMember.mockResolvedValue(target);
		mocks.removeSwarmMember.mockResolvedValue({ runtimeRevoked: true });

		const response = await json(`/${swarmId}/members/${workerId}`, "DELETE");

		expect(response.status).toBe(200);
		expect(mocks.removeSwarmMember).toHaveBeenCalledWith(target, "removed");
		expect(await response.json()).toMatchObject({ status: "removed", runtimeRevoked: true });
	});

	it("lets the owning human end a swarm and refuses a second end", async () => {
		mocks.agent = null;
		mocks.loadSwarmForCaller.mockResolvedValue({ ok: true, swarm, membership: null });
		mocks.endSwarm.mockResolvedValue({
			swarm: { ...swarm, status: "ended", endedAt: joinedAt },
			removedMembers: 3,
			revokedRuntimes: 2,
		});

		const response = await json(`/${swarmId}/end`, "POST");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			swarm: { status: "ended" },
			removedMembers: 3,
			revokedRuntimes: 2,
		});

		mocks.loadSwarmForCaller.mockResolvedValue({
			ok: true,
			swarm: { ...swarm, status: "ended" },
			membership: null,
		});
		const again = await json(`/${swarmId}/end`, "POST");
		expect(again.status).toBe(409);
		expect(await again.json()).toMatchObject({ error: "swarm_ended" });
	});

	it("refuses end from a worker", async () => {
		mocks.agent = workerAgent;
		mocks.loadSwarmForCaller.mockResolvedValue({
			ok: true,
			swarm,
			membership: member({ agentProfileId: workerId, kind: "worker", role: "parser" }),
		});

		const response = await json(`/${swarmId}/end`, "POST");

		expect(response.status).toBe(403);
		expect(mocks.endSwarm).not.toHaveBeenCalled();
	});
});
