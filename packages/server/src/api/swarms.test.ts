import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	userId: "00000000-0000-4000-8000-000000000001",
	agent: null as { id: string; userId: string } | null,
	grants: ["swarms:read", "swarms:manage"] as string[],
	transaction: vi.fn(),
	insert: vi.fn(),
	swarmFindMany: vi.fn(),
	memberFindMany: vi.fn(),
	profileFindFirst: vi.fn(),
	loadSwarmForCaller: vi.fn(),
	enrollSwarmMember: vi.fn(),
	revokeCreatedWorkers: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		transaction: mocks.transaction,
		insert: mocks.insert,
		query: {
			swarm: { findMany: mocks.swarmFindMany },
			swarmMember: { findMany: mocks.memberFindMany },
		},
	},
}));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId });
		c.set("agent", mocks.agent);
		c.set("agentSession", mocks.agent ? { agent: { id: "runtime-1" } } : null);
		await next();
	},
	requireAgentCapability:
		(capability: string) => async (c: { get: (key: string) => unknown }, next: () => Promise<void>) => {
			if (c.get("agentSession") && !mocks.grants.includes(capability)) {
				return Response.json({ error: `Requires capability ${capability}` }, { status: 403 });
			}
			await next();
		},
	agentHasCapability: (_agent: unknown, capability: string) => mocks.grants.includes(capability),
}));

vi.mock("@server/features/swarms/swarms", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/swarms/swarms")>()),
	loadSwarmForCaller: mocks.loadSwarmForCaller,
	enrollSwarmMember: mocks.enrollSwarmMember,
	revokeCreatedWorkers: mocks.revokeCreatedWorkers,
}));

import { reject } from "@server/http/errors";
import app from "./swarms";

const swarmId = "00000000-0000-4000-8000-000000000010";
const orchestratorId = "00000000-0000-4000-8000-000000000002";
const workerId = "00000000-0000-4000-8000-000000000003";
const swarm = { id: swarmId, ownerUserId: mocks.userId, name: "checkout-fix", status: "active" };

function member(overrides: Record<string, unknown> = {}) {
	return {
		id: "member-worker",
		swarmId,
		agentProfileId: workerId,
		kind: "worker",
		role: "parser",
		createdBySwarm: true,
		status: "active",
		joinedAt: new Date("2026-01-02T00:00:00.000Z"),
		removedAt: null,
		agent: {
			id: workerId,
			username: "parser-x9q2",
			name: "Parser",
			description: null,
			kind: "ephemeral",
			agentAuthId: "runtime-worker",
			user: { id: mocks.userId, username: "tony" },
		},
		...overrides,
	};
}

const orchestrator = member({
	id: "member-orchestrator",
	agentProfileId: orchestratorId,
	kind: "orchestrator",
	role: "orchestrator",
	createdBySwarm: false,
});

function loaded(overrides: Record<string, unknown> = {}) {
	return { swarm, members: [orchestrator, member()], membership: null, canManage: true, ...overrides };
}

function actAs(agentId: string | null, grants = ["swarms:read", "swarms:manage"]) {
	mocks.agent = agentId ? { id: agentId, userId: mocks.userId } : null;
	mocks.grants = grants;
}

/** Transaction handle for mutations; the swarm lookup itself is mocked at the feature level. */
function transactionHandle(updated: unknown = swarm, inserted: unknown[] = []) {
	const returning = vi.fn();
	for (const row of inserted) returning.mockResolvedValueOnce([row]);
	const values = vi.fn().mockReturnValue({ returning });
	return {
		handle: {
			query: { agentProfile: { findFirst: mocks.profileFindFirst } },
			insert: () => ({ values }),
			update: () => ({
				set: () => ({ where: () => Object.assign(Promise.resolve(), { returning: async () => [updated] }) }),
			}),
		},
		values,
	};
}

function post(path: string, body?: unknown) {
	return app.request(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	});
}

describe("swarm routes", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		actAs(orchestratorId);
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle().handle));
		mocks.revokeCreatedWorkers.mockResolvedValue(0);
	});

	it("creates a swarm and enrolls an agent caller as its orchestrator", async () => {
		const tx = transactionHandle(swarm, [swarm, orchestrator]);
		mocks.transaction.mockImplementation(async (operation) => operation(tx.handle));

		const response = await post("/", { name: "checkout-fix" });

		expect(response.status).toBe(201);
		expect(tx.values).toHaveBeenNthCalledWith(1, { ownerUserId: mocks.userId, name: "checkout-fix" });
		expect(tx.values).toHaveBeenNthCalledWith(2, {
			swarmId,
			agentProfileId: orchestratorId,
			kind: "orchestrator",
			role: "orchestrator",
		});
		expect(await response.json()).toMatchObject({
			swarm: { name: "checkout-fix" },
			membership: { role: "orchestrator" },
		});
	});

	it("generates a name for a human caller and skips enrollment", async () => {
		actAs(null);
		const returning = vi.fn().mockResolvedValue([swarm]);
		const values = vi.fn().mockReturnValue({ returning });
		mocks.insert.mockReturnValue({ values });

		const response = await post("/");

		expect(response.status).toBe(201);
		expect(mocks.transaction).not.toHaveBeenCalled();
		expect(values).toHaveBeenCalledOnce();
		expect(values.mock.calls[0]?.[0]).toMatchObject({ name: expect.stringMatching(/^swarm-[a-z2-9]{4}$/) });
		expect(await response.json()).toMatchObject({ membership: null });
	});

	it("reports an active name clash", async () => {
		mocks.transaction.mockRejectedValue(Object.assign(new Error("duplicate"), { code: "23505" }));
		const response = await post("/", { name: "checkout-fix" });
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "swarm_name_taken" });
	});

	it("requires swarms:manage to create", async () => {
		actAs(orchestratorId, ["swarms:read"]);
		expect((await post("/")).status).toBe(403);
	});

	it("lists an agent's memberships by swarm status, reaching ended swarms beyond the active filter", async () => {
		const ended = { ...swarm, id: "ended", status: "ended" };
		mocks.memberFindMany.mockResolvedValue([
			{ ...orchestrator, agent: undefined, swarm },
			{ ...orchestrator, agent: undefined, status: "removed", swarm: ended },
		]);

		const active = await (await app.request("/")).json();
		expect(active.swarms).toHaveLength(1);
		expect(active.swarms[0]).toMatchObject({ swarm: { id: swarmId }, membership: { role: "orchestrator" } });
		expect(mocks.memberFindMany.mock.calls[0]?.[0]).toMatchObject({ where: { status: { eq: "active" } } });

		const all = await (await app.request("/?status=all")).json();
		expect(all.swarms).toHaveLength(2);
		expect(mocks.memberFindMany.mock.calls[1]?.[0].where).not.toHaveProperty("status");

		const endedOnly = await (await app.request("/?status=ended")).json();
		expect(endedOnly.swarms).toEqual([expect.objectContaining({ swarm: ended })]);
	});

	it("lists every swarm for the owner", async () => {
		actAs(null);
		mocks.swarmFindMany.mockResolvedValue([swarm]);
		expect(await (await app.request("/")).json()).toEqual({ swarms: [{ swarm, membership: null }] });
	});

	it("shows a swarm with member handles", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue(loaded());
		const response = await app.request(`/${swarmId}`);
		expect(response.status).toBe(200);
		expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(expect.anything(), swarmId, expect.anything());
		expect(await response.json()).toMatchObject({
			swarm,
			members: [
				{ handle: "tony/parser-x9q2", role: "orchestrator", kind: "orchestrator" },
				{ handle: "tony/parser-x9q2", role: "parser", name: "Parser", createdBySwarm: true },
			],
		});
	});

	it("passes swarm lookup failures through", async () => {
		mocks.loadSwarmForCaller.mockImplementation(() => reject(404, "swarm_not_found", "Swarm not found"));
		const response = await app.request(`/${swarmId}`);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "swarm_not_found", message: "Swarm not found" });
	});

	describe("enrollment", () => {
		it("rejects callers who cannot manage the swarm", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await post(`/${swarmId}/members`, { username: "front-desk" });
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: "not_swarm_orchestrator" });
		});

		it("looks the agent up by username under the swarm owner", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			mocks.profileFindFirst.mockResolvedValue(null);
			const response = await post(`/${swarmId}/members`, { username: "front-desk" });
			expect(response.status).toBe(404);
			expect(mocks.profileFindFirst).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						userId: { eq: mocks.userId },
						username: { eq: "front-desk" },
						OR: [
							{ kind: "persistent" },
							{
								kind: "ephemeral",
								agentAuth: {
									status: "active",
									OR: [{ expiresAt: { isNull: true } }, { expiresAt: { gt: expect.any(Date) } }],
								},
							},
						],
					}),
				}),
			);
		});

		it.each([
			["active ephemeral", { kind: "ephemeral", agentAuthId: "runtime-front-desk" }],
			["unbound persistent", { kind: "persistent", agentAuthId: null }],
		])("enrolls an %s profile under lock", async (_label, profileState) => {
			const profile = {
				...member().agent,
				...profileState,
				id: "front-desk-id",
				username: "front-desk",
				name: "Front desk",
			};
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			mocks.profileFindFirst.mockResolvedValue(profile);
			mocks.enrollSwarmMember.mockResolvedValue({
				member: { ...member({ agentProfileId: "front-desk-id", role: "front-desk" }), agent: undefined },
				created: true,
			});

			const response = await post(`/${swarmId}/members`, { username: "front-desk" });

			expect(response.status).toBe(201);
			expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(expect.anything(), swarmId, expect.anything(), true);
			expect(mocks.enrollSwarmMember).toHaveBeenCalledWith(expect.anything(), swarm, expect.any(Array), {
				agentProfileId: "front-desk-id",
				role: "front-desk",
				kind: "worker",
				createdBySwarm: false,
			});
			expect(await response.json()).toMatchObject({
				created: true,
				member: { handle: "tony/front-desk", role: "front-desk", name: "Front desk" },
			});
		});

		it.each(["revoked", "expired"])("rejects a %s ephemeral profile as not found", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			// The relational live-profile filter excludes both states before the route sees a row.
			mocks.profileFindFirst.mockResolvedValue(null);

			const response = await post(`/${swarmId}/members`, { username: "retired-worker" });

			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({ error: "agent_not_found" });
			expect(mocks.enrollSwarmMember).not.toHaveBeenCalled();
		});
	});

	describe("removal", () => {
		it("lets a worker leave with the read capability and revokes its swarm-created runtime", async () => {
			actAs(workerId, ["swarms:read"]);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			mocks.revokeCreatedWorkers.mockResolvedValue(1);
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				swarmId,
				agentProfileId: workerId,
				status: "left",
				runtimeRevoked: true,
			});
			expect(mocks.revokeCreatedWorkers).toHaveBeenCalledWith(expect.anything(), [
				expect.objectContaining({ agentProfileId: workerId }),
			]);
		});

		it("stops a worker from removing someone else", async () => {
			actAs(workerId);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await app.request(`/${swarmId}/members/${orchestratorId}`, { method: "DELETE" });
			expect(response.status).toBe(403);
		});

		it("requires swarms:manage to remove another member", async () => {
			actAs(orchestratorId, ["swarms:read"]);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(403);
			expect(mocks.transaction).not.toHaveBeenCalled();
		});

		it("reports a member that is not active", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ members: [orchestrator, member({ status: "removed" })] }));
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({ error: "member_not_found" });
		});

		it("requires ending the swarm instead of removing its orchestrator", async () => {
			actAs(null);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			const response = await app.request(`/${swarmId}/members/${orchestratorId}`, { method: "DELETE" });
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({ error: "orchestrator_must_end_swarm" });
		});

		it("fails the request when revocation fails, so the removal rolls back with it", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			mocks.revokeCreatedWorkers.mockRejectedValue(new Error("db down"));
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(500);
		});
	});

	describe("end", () => {
		it("refuses to end an ended swarm", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ swarm: { ...swarm, status: "ended" } }));
			const response = await post(`/${swarmId}/end`);
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({ error: "swarm_ended" });
		});

		it("removes every active member and revokes swarm-created workers in the same transaction", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			const ended = { ...swarm, status: "ended" };
			mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle(ended).handle));
			mocks.revokeCreatedWorkers.mockResolvedValue(1);

			const response = await post(`/${swarmId}/end`);

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ swarm: ended, removedMembers: 2, revokedRuntimes: 1 });
			expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(expect.anything(), swarmId, expect.anything(), true);
			expect(mocks.revokeCreatedWorkers).toHaveBeenCalledWith(expect.anything(), [
				expect.objectContaining({ agentProfileId: orchestratorId }),
				expect.objectContaining({ agentProfileId: workerId }),
			]);
		});

		it("refuses callers who cannot manage the swarm", async () => {
			actAs(workerId);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await post(`/${swarmId}/end`);
			expect(response.status).toBe(403);
			expect(mocks.revokeCreatedWorkers).not.toHaveBeenCalled();
		});
	});
});
