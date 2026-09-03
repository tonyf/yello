import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	swarmFindFirst: vi.fn(),
	insert: vi.fn(),
	lock: vi.fn(),
	updateSet: vi.fn(),
	loadVisibilityContext: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		query: { swarm: { findFirst: mocks.swarmFindFirst } },
		insert: mocks.insert,
		select: () => ({ from: () => ({ where: () => ({ for: mocks.lock }) }) }),
		update: () => ({ set: mocks.updateSet }),
	},
}));

vi.mock("@server/features/agents/visibility-context", () => ({
	loadVisibilityContext: mocks.loadVisibilityContext,
}));

import { db } from "@server/db";
import { connectionKey } from "@server/features/agents/visibility";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import type { HTTPException } from "hono/http-exception";
import {
	enrollSwarmMember,
	type LoadedMember,
	loadSwarmForCaller,
	MAX_SWARM_MEMBERS,
	memberView,
	revokeCreatedAgents,
} from "./swarms";

const userId = "00000000-0000-4000-8000-000000000001";
const otherUserId = "00000000-0000-4000-8000-000000000009";
const coordinatorId = "00000000-0000-4000-8000-000000000002";
const workerId = "00000000-0000-4000-8000-000000000003";
const swarmId = "00000000-0000-4000-8000-000000000010";

const swarm = {
	id: swarmId,
	ownerUserId: userId,
	organizationId: null,
	name: "checkout-fix",
	visibility: "private" as const,
	status: "active" as const,
};

function member(overrides: Partial<LoadedMember> & Partial<{ username: string }> = {}): LoadedMember {
	const { username = "parser-x9q2", ...rest } = overrides;
	return {
		id: crypto.randomUUID(),
		swarmId,
		agentProfileId: workerId,
		role: "parser",
		createdBySwarm: true,
		status: "active",
		joinedAt: new Date("2026-01-02T00:00:00.000Z"),
		removedAt: null,
		agent: {
			id: workerId,
			username,
			name: "Parser",
			description: null,
			kind: "ephemeral",
			agentAuthId: "runtime-worker",
			user: { id: userId, username: "tony" },
		},
		...rest,
	};
}

const coordinator = member({
	agentProfileId: coordinatorId,
	role: "coordinator",
	createdBySwarm: false,
	username: "coordinator-k7q2",
});

function agent(id: string) {
	return { id, userId } as never;
}

async function rejection(promise: Promise<unknown>) {
	const error = (await promise.then(
		() => undefined,
		(caught) => caught,
	)) as HTTPException;
	return { status: error.status, body: await error.getResponse().json() };
}

describe("swarm access", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.loadVisibilityContext.mockResolvedValue({
			connectionPairs: new Set(),
			organizationIdsByUserId: new Map(),
		});
	});

	it("shows the owner every swarm and lets the owner manage it", async () => {
		mocks.swarmFindFirst.mockResolvedValue({ ...swarm, members: [coordinator] });
		const loaded = await loadSwarmForCaller(db, swarmId, { userId, agent: null });
		expect(loaded).toMatchObject({ swarm, membership: null, canManage: true });
		expect(loaded.members).toHaveLength(1);
		expect(mocks.lock).not.toHaveBeenCalled();
	});

	it("locks the swarm row before loading it for a mutation", async () => {
		mocks.swarmFindFirst.mockResolvedValue({ ...swarm, members: [] });
		await loadSwarmForCaller(db, swarmId, { userId, agent: null }, true);
		expect(mocks.lock).toHaveBeenCalledWith("update");
	});

	it("reports an unknown private swarm and a foreign account as not found", async () => {
		mocks.swarmFindFirst.mockResolvedValue({ ...swarm, ownerUserId: otherUserId, members: [] });
		expect(await rejection(loadSwarmForCaller(db, swarmId, { userId, agent: null }))).toEqual({
			status: 404,
			body: { error: "swarm_not_found", message: "Swarm not found" },
		});
		mocks.swarmFindFirst.mockResolvedValue(undefined);
		expect((await rejection(loadSwarmForCaller(db, swarmId, { userId, agent: null }))).status).toBe(404);
	});

	it("shows a contacts-visible swarm to a connected account without granting management", async () => {
		mocks.swarmFindFirst.mockResolvedValue({
			...swarm,
			ownerUserId: otherUserId,
			visibility: "public",
			members: [],
		});
		mocks.loadVisibilityContext.mockResolvedValue({
			connectionPairs: new Set([connectionKey(userId, otherUserId)]),
			organizationIdsByUserId: new Map(),
		});

		const loaded = await loadSwarmForCaller(db, swarmId, { userId, agent: null });

		expect(loaded).toMatchObject({ swarm: { visibility: "public" }, membership: null, canManage: false });
	});

	it("shows an organization-visible swarm only to members of its organization", async () => {
		const organizationId = "00000000-0000-4000-8000-000000000020";
		mocks.swarmFindFirst.mockResolvedValue({
			...swarm,
			ownerUserId: otherUserId,
			organizationId,
			visibility: "organization",
			members: [],
		});
		mocks.loadVisibilityContext.mockResolvedValue({
			connectionPairs: new Set(),
			organizationIdsByUserId: new Map([
				[userId, new Set([organizationId])],
				[otherUserId, new Set([organizationId])],
			]),
		});

		expect(await loadSwarmForCaller(db, swarmId, { userId, agent: null })).toMatchObject({
			swarm: { visibility: "organization", organizationId },
			canManage: false,
		});

		mocks.loadVisibilityContext.mockResolvedValue({
			connectionPairs: new Set(),
			organizationIdsByUserId: new Map([[otherUserId, new Set([organizationId])]]),
		});
		expect((await rejection(loadSwarmForCaller(db, swarmId, { userId, agent: null }))).status).toBe(404);
	});

	it("lets the owning account view a private swarm without granting management", async () => {
		mocks.swarmFindFirst.mockResolvedValue({ ...swarm, members: [coordinator, member({ status: "removed" })] });
		const removed = await loadSwarmForCaller(db, swarmId, { userId, agent: agent(workerId) });
		expect(removed.canManage).toBe(false);
		const outsider = await loadSwarmForCaller(db, swarmId, { userId, agent: agent("outsider") });
		expect(outsider.canManage).toBe(false);
	});

	it("lets every active member manage when its session has the manage capability", async () => {
		mocks.swarmFindFirst.mockResolvedValue({ ...swarm, members: [coordinator, member()] });
		expect((await loadSwarmForCaller(db, swarmId, { userId, agent: agent(coordinatorId) })).canManage).toBe(true);
		const worker = await loadSwarmForCaller(db, swarmId, { userId, agent: agent(workerId) });
		expect(worker.canManage).toBe(true);
		expect(worker.membership).toMatchObject({ role: "parser" });
		expect(worker.membership).not.toHaveProperty("agent");
	});

	it("composes handles from the owner and agent usernames", () => {
		expect(memberView(member())).toMatchObject({ handle: "tony/parser-x9q2", name: "Parser", role: "parser" });
	});
});

describe("enrollSwarmMember", () => {
	const input = { agentProfileId: workerId, role: "parser", createdBySwarm: false };

	beforeEach(() => vi.resetAllMocks());

	it("rejects an ended swarm", async () => {
		expect((await rejection(enrollSwarmMember(db, { ...swarm, status: "ended" }, [], input))).body).toMatchObject({
			error: "swarm_ended",
		});
	});

	it("returns the existing membership when the active member already holds the role", async () => {
		const existing = member();
		const result = await enrollSwarmMember(db, swarm, [existing], input);
		expect(result).toEqual({ member: expect.objectContaining({ id: existing.id }), created: false });
		expect(mocks.insert).not.toHaveBeenCalled();
	});

	it("rejects an active member asking for a different role", async () => {
		const result = await rejection(enrollSwarmMember(db, swarm, [member()], { ...input, role: "reviewer" }));
		expect(result).toMatchObject({ status: 409, body: { error: "swarm_member_conflict" } });
	});

	it("enforces the member limit", async () => {
		const workers = Array.from({ length: MAX_SWARM_MEMBERS }, (_, index) =>
			member({ agentProfileId: `worker-${index}`, role: `role-${index}` }),
		);
		expect((await rejection(enrollSwarmMember(db, swarm, workers, input))).body).toMatchObject({
			error: "swarm_full",
		});
	});

	it("upserts the membership row and reports it as created", async () => {
		const row = { id: "member-1", swarmId, ...input, status: "active" };
		const onConflictDoUpdate = vi.fn().mockReturnValue({ returning: async () => [row] });
		const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
		mocks.insert.mockReturnValue({ values });

		const removed = member({ status: "removed" });
		expect(await enrollSwarmMember(db, swarm, [removed], input)).toEqual({ member: row, created: true });
		expect(values).toHaveBeenCalledWith({ swarmId, ...input });
		expect(onConflictDoUpdate).toHaveBeenCalledWith(
			expect.objectContaining({ set: expect.objectContaining({ status: "active", removedAt: null }) }),
		);
	});

	it("maps a unique violation from the membership indexes to a conflict", async () => {
		const violation = Object.assign(new Error("duplicate key"), { code: "23505" });
		expect(isUniqueViolation(violation)).toBe(true);
		mocks.insert.mockReturnValue({
			values: () => ({ onConflictDoUpdate: () => ({ returning: () => Promise.reject(violation) }) }),
		});
		expect(await rejection(enrollSwarmMember(db, swarm, [], input))).toMatchObject({
			status: 409,
			body: { error: "swarm_member_conflict" },
		});
	});
});

describe("revokeCreatedAgents", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.updateSet.mockReturnValue({ where: async () => undefined });
	});

	it("revokes only the runtimes of ephemeral agents the swarm created", async () => {
		const revoked = await revokeCreatedAgents(db, [
			coordinator,
			member(),
			member({ createdBySwarm: false, agentProfileId: "enrolled" }),
			member({ agentProfileId: "persistent", agent: { ...member().agent, kind: "persistent" } }),
			member({ agentProfileId: "unbound", agent: { ...member().agent, agentAuthId: null } }),
		]);
		expect(revoked).toBe(1);
		expect(mocks.updateSet.mock.calls.map(([values]) => values)).toEqual([
			expect.objectContaining({ status: "revoked", publicKey: "", kid: null }),
			expect.objectContaining({ status: "revoked" }),
		]);
	});

	it("touches nothing when no member qualifies", async () => {
		expect(await revokeCreatedAgents(db, [coordinator])).toBe(0);
		expect(mocks.updateSet).not.toHaveBeenCalled();
	});
});
