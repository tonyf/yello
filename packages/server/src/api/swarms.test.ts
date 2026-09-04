import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	userId: "00000000-0000-4000-8000-000000000001",
	agent: null as { id: string; userId: string; username: string; organizationId: string | null } | null,
	grants: ["swarms:read", "swarms:manage"] as string[],
	transaction: vi.fn(),
	insert: vi.fn(),
	update: vi.fn(),
	swarmFindMany: vi.fn(),
	memberFindMany: vi.fn(),
	loadSwarmForCaller: vi.fn(),
	listSwarmMembers: vi.fn(),
	findSwarmMember: vi.fn(),
	enrollSwarmMember: vi.fn(),
	findLiveOwnedAgentForEnrollment: vi.fn(),
	randomSuffix: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		transaction: mocks.transaction,
		insert: mocks.insert,
		update: mocks.update,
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
	agentHasCapability: (_agent: unknown, capability: string) => mocks.grants.includes(capability),
}));

vi.mock("@server/features/swarms/swarms", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/swarms/swarms")>()),
	loadSwarmForCaller: mocks.loadSwarmForCaller,
	listSwarmMembers: mocks.listSwarmMembers,
	findSwarmMember: mocks.findSwarmMember,
	enrollSwarmMember: mocks.enrollSwarmMember,
	findLiveOwnedAgentForEnrollment: mocks.findLiveOwnedAgentForEnrollment,
}));

vi.mock("@server/features/agents/usernames", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/features/agents/usernames")>()),
	randomSuffix: mocks.randomSuffix,
}));

import { reject } from "@server/http/errors";
import app from "./swarms";

const swarmId = "00000000-0000-4000-8000-000000000010";
const managerId = "00000000-0000-4000-8000-000000000002";
const workerId = "00000000-0000-4000-8000-000000000003";
const swarm = {
	id: swarmId,
	ownerUserId: mocks.userId,
	organizationId: null,
	name: "checkout-fix",
	visibility: "private",
	status: "active",
};

function member(overrides: Record<string, unknown> = {}) {
	return {
		id: "member-worker",
		swarmId,
		agentProfileId: workerId,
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

const manager = member({
	id: "member-manager",
	agentProfileId: managerId,
	agent: {
		...member().agent,
		id: managerId,
		username: "manager-k7q2",
		name: "Manager",
		agentAuthId: "runtime-manager",
	},
});

function loaded(overrides: Record<string, unknown> = {}) {
	return { swarm, membership: null, canManage: true, ...overrides };
}

function actAs(agentId: string | null, grants = ["swarms:read", "swarms:manage"]) {
	mocks.agent = agentId ? { id: agentId, userId: mocks.userId, username: "manager-k7q2", organizationId: null } : null;
	mocks.grants = grants;
}

/** Transaction handle for mutations; the swarm lookup itself is mocked at the feature level. */
function transactionHandle(updated: unknown = swarm, inserted: unknown[] = [], updateResults: unknown[][] = []) {
	const insertReturning = vi.fn();
	for (const row of inserted) insertReturning.mockResolvedValueOnce([row]);
	const updateReturning = vi.fn().mockResolvedValue([updated]);
	for (const rows of updateResults) updateReturning.mockResolvedValueOnce(rows);
	const values = vi.fn().mockReturnValue({ returning: insertReturning });
	return {
		handle: {
			insert: () => ({ values }),
			update: () => ({
				set: () => ({ where: () => ({ returning: updateReturning }) }),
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

function patch(path: string, body: unknown) {
	return app.request(path, {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("swarm routes", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		actAs(managerId);
		mocks.randomSuffix.mockReturnValue("x9q2");
		mocks.transaction.mockImplementation(async (operation) => operation(transactionHandle().handle));
		mocks.listSwarmMembers.mockResolvedValue({
			members: [manager, member()],
			pagination: { page: 1, pageSize: 20, hasMore: false },
		});
		mocks.findSwarmMember.mockResolvedValue(member());
	});

	it("creates a swarm and enrolls an agent caller as a member", async () => {
		const tx = transactionHandle(swarm, [swarm, manager]);
		mocks.transaction.mockImplementation(async (operation) => operation(tx.handle));

		const response = await post("/", { name: "checkout-fix" });

		expect(response.status).toBe(201);
		expect(tx.values).toHaveBeenNthCalledWith(1, {
			ownerUserId: mocks.userId,
			organizationId: null,
			name: "checkout-fix",
			visibility: "private",
		});
		expect(tx.values).toHaveBeenNthCalledWith(2, {
			swarmId,
			agentProfileId: managerId,
		});
		expect(await response.json()).toMatchObject({
			swarm: { name: "checkout-fix" },
			membership: { agentProfileId: managerId },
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
		expect(mocks.transaction).toHaveBeenCalledOnce();
	});

	it("retries a generated name after a collision", async () => {
		actAs(null);
		mocks.randomSuffix.mockReturnValueOnce("aaaa").mockReturnValueOnce("bbbb");
		const returning = vi
			.fn()
			.mockRejectedValueOnce(Object.assign(new Error("duplicate"), { code: "23505" }))
			.mockResolvedValueOnce([{ ...swarm, name: "swarm-bbbb" }]);
		const values = vi.fn().mockReturnValue({ returning });
		mocks.insert.mockReturnValue({ values });

		const response = await post("/");

		expect(response.status).toBe(201);
		expect(values).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: "swarm-aaaa" }));
		expect(values).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: "swarm-bbbb" }));
		expect(await response.json()).toMatchObject({ swarm: { name: "swarm-bbbb" } });
	});

	it("requires swarms:manage to create", async () => {
		actAs(managerId, ["swarms:read"]);
		expect((await post("/")).status).toBe(403);
	});

	it("requires an organization context for organization visibility", async () => {
		const response = await post("/", { name: "checkout-fix", visibility: "organization" });

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "organization_required" });
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

	it("lists an agent's memberships by swarm status, reaching ended swarms beyond the active filter", async () => {
		const ended = { ...swarm, id: "ended", status: "ended" };
		mocks.memberFindMany.mockResolvedValue([
			{ ...manager, agent: undefined, swarm },
			{ ...manager, agent: undefined, status: "removed", swarm: ended },
		]);

		const active = await (await app.request("/")).json();
		expect(active.swarms).toHaveLength(1);
		expect(active.swarms[0]).toMatchObject({ swarm: { id: swarmId }, membership: { agentProfileId: managerId } });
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
			members: [{ handle: "tony/manager-k7q2" }, { handle: "tony/parser-x9q2", name: "Parser" }],
			canManage: true,
			pagination: { page: 1, pageSize: 20, hasMore: false },
		});
	});

	it("returns the requested roster page", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue(loaded());
		mocks.listSwarmMembers.mockResolvedValue({
			members: [member()],
			pagination: { page: 2, pageSize: 1, hasMore: true },
		});

		const response = await app.request(`/${swarmId}?page=2&pageSize=1`);

		expect(response.status).toBe(200);
		expect(mocks.listSwarmMembers).toHaveBeenCalledWith(expect.anything(), swarmId, 2, 1);
		expect(await response.json()).toMatchObject({
			members: [{ handle: "tony/parser-x9q2" }],
			pagination: { page: 2, pageSize: 1, hasMore: true },
		});
	});

	it("does not advertise management to a member without swarms:manage", async () => {
		actAs(managerId, ["swarms:read"]);
		mocks.loadSwarmForCaller.mockResolvedValue(loaded());

		const response = await app.request(`/${swarmId}`);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ canManage: false });
	});

	it("passes swarm lookup failures through", async () => {
		mocks.loadSwarmForCaller.mockImplementation(() => reject(404, "swarm_not_found", "Swarm not found"));
		const response = await app.request(`/${swarmId}`);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "swarm_not_found", message: "Swarm not found" });
	});

	it("lets an active member update swarm visibility", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue(loaded());
		const updated = { ...swarm, visibility: "public" };
		const tx = transactionHandle(updated);
		mocks.transaction.mockImplementation(async (operation) => operation(tx.handle));

		const response = await patch(`/${swarmId}`, { visibility: "public" });

		expect(response.status).toBe(200);
		expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(
			tx.handle,
			swarmId,
			expect.objectContaining({ agent: expect.objectContaining({ id: managerId }) }),
			true,
		);
		expect(await response.json()).toEqual(updated);
	});

	it("does not update an ended swarm's visibility", async () => {
		mocks.loadSwarmForCaller.mockResolvedValue(loaded({ swarm: { ...swarm, status: "ended" } }));

		const response = await patch(`/${swarmId}`, { visibility: "public" });

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "swarm_ended" });
	});

	describe("enrollment", () => {
		it("rejects callers who cannot manage the swarm", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await post(`/${swarmId}/members`, { username: "front-desk" });
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: "swarm_management_forbidden" });
		});

		it("looks the agent up by username under the swarm owner", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			mocks.findLiveOwnedAgentForEnrollment.mockResolvedValue(null);
			const response = await post(`/${swarmId}/members`, { username: "front-desk" });
			expect(response.status).toBe(404);
			expect(mocks.findLiveOwnedAgentForEnrollment).toHaveBeenCalledWith(
				expect.anything(),
				mocks.userId,
				"front-desk",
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
			mocks.findLiveOwnedAgentForEnrollment.mockResolvedValue(profile);
			mocks.enrollSwarmMember.mockResolvedValue({
				member: { ...member({ agentProfileId: "front-desk-id" }), agent: undefined },
				created: true,
			});

			const response = await post(`/${swarmId}/members`, { username: "front-desk" });

			expect(response.status).toBe(201);
			expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(expect.anything(), swarmId, expect.anything(), true);
			expect(mocks.enrollSwarmMember).toHaveBeenCalledWith(expect.anything(), swarm, {
				agentProfileId: "front-desk-id",
			});
			expect(await response.json()).toMatchObject({
				created: true,
				member: { handle: "tony/front-desk", name: "Front desk" },
			});
		});

		it.each(["revoked", "expired"])("rejects a %s ephemeral profile as not found", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			mocks.findLiveOwnedAgentForEnrollment.mockResolvedValue(null);

			const response = await post(`/${swarmId}/members`, { username: "retired-worker" });

			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({ error: "agent_not_found" });
			expect(mocks.enrollSwarmMember).not.toHaveBeenCalled();
		});
	});

	describe("removal", () => {
		it("lets a member leave with the read capability", async () => {
			actAs(workerId, ["swarms:read"]);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				swarmId,
				agentProfileId: workerId,
				status: "left",
			});
		});

		it("stops a nonmember from removing someone else", async () => {
			actAs(workerId);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await app.request(`/${swarmId}/members/${managerId}`, { method: "DELETE" });
			expect(response.status).toBe(403);
		});

		it("requires swarms:manage to remove another member", async () => {
			actAs(managerId, ["swarms:read"]);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(403);
			expect(mocks.transaction).not.toHaveBeenCalled();
		});

		it("reports a member that is not active", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			mocks.findSwarmMember.mockResolvedValue(member({ status: "removed" }));
			const response = await app.request(`/${swarmId}/members/${workerId}`, { method: "DELETE" });
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({ error: "member_not_found" });
		});

		it("lets the account owner remove any active member", async () => {
			actAs(null);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			const response = await app.request(`/${swarmId}/members/${managerId}`, { method: "DELETE" });
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ agentProfileId: managerId, status: "removed" });
		});
	});

	describe("end", () => {
		it("refuses to end an ended swarm", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ swarm: { ...swarm, status: "ended" } }));
			const response = await post(`/${swarmId}/end`);
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({ error: "swarm_ended" });
		});

		it("removes every active member in the same transaction that ends the swarm", async () => {
			mocks.loadSwarmForCaller.mockResolvedValue(loaded());
			const ended = { ...swarm, status: "ended" };
			const tx = transactionHandle(ended, [], [[{ id: "member-1" }, { id: "member-2" }], [ended]]);
			mocks.transaction.mockImplementation(async (operation) => operation(tx.handle));

			const response = await post(`/${swarmId}/end`);

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ swarm: ended, removedMembers: 2 });
			expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(expect.anything(), swarmId, expect.anything(), true);
		});

		it("refuses callers who cannot manage the swarm", async () => {
			actAs(workerId);
			mocks.loadSwarmForCaller.mockResolvedValue(loaded({ canManage: false }));
			const response = await post(`/${swarmId}/end`);
			expect(response.status).toBe(403);
		});
	});
});
