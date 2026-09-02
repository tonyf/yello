import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	swarmFindFirst: vi.fn(),
	swarmFindMany: vi.fn(),
	memberFindFirst: vi.fn(),
	select: vi.fn(),
	transaction: vi.fn(),
	update: vi.fn(),
	revokeAgentRuntimes: vi.fn(),
}));

vi.mock("@server/db", () => ({
	db: {
		query: {
			swarm: { findFirst: mocks.swarmFindFirst, findMany: mocks.swarmFindMany },
			swarmMember: { findFirst: mocks.memberFindFirst },
		},
		select: mocks.select,
		transaction: mocks.transaction,
		update: mocks.update,
	},
}));

vi.mock("@server/features/agents/runtime-revocation", () => ({
	revokeAgentRuntimes: mocks.revokeAgentRuntimes,
}));

import {
	areActiveSwarmPeers,
	canManageSwarm,
	composeHandle,
	createSwarm,
	endSwarm,
	enrollSwarmMember,
	loadSwarmForCaller,
	MAX_SWARM_WORKERS,
	removeSwarmMember,
} from "./swarms";

const userId = "00000000-0000-4000-8000-000000000001";
const otherUserId = "00000000-0000-4000-8000-000000000009";
const orchestratorId = "00000000-0000-4000-8000-000000000002";
const workerId = "00000000-0000-4000-8000-000000000003";
const swarmId = "00000000-0000-4000-8000-000000000010";

const swarm = {
	id: swarmId,
	ownerUserId: userId,
	name: "checkout-fix",
	status: "active" as const,
	createdBy: orchestratorId,
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	updatedAt: new Date("2026-01-01T00:00:00.000Z"),
	endedAt: null,
};

const orchestrator = {
	id: orchestratorId,
	name: "Orchestrator",
	username: "orchestrator-k7q2",
	description: null,
	image: null,
	visibility: "private" as const,
	kind: "ephemeral" as const,
	userId,
	organizationId: null,
	agentAuthId: "00000000-0000-4000-8000-000000000030",
	retiredAt: null,
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

function member(overrides: Record<string, unknown> = {}) {
	return {
		id: "00000000-0000-4000-8000-000000000020",
		swarmId,
		agentProfileId: orchestratorId,
		ownerUserId: userId,
		kind: "orchestrator" as const,
		role: "orchestrator",
		createdBySwarm: false,
		status: "active" as const,
		joinedAt: new Date("2026-01-02T00:00:00.000Z"),
		removedAt: null,
		...overrides,
	};
}

/**
 * Queue results for successive `db.select()` chains. Each entry resolves the
 * terminal call of one chain regardless of which builder methods precede it.
 */
function queueSelects(results: unknown[][]) {
	const queue = [...results];
	const chain = () => {
		const result = queue.shift() ?? [];
		const terminal = Promise.resolve(result);
		const builder: Record<string, unknown> = {
			from: () => builder,
			innerJoin: () => builder,
			where: () => builder,
			orderBy: () => builder,
			limit: () => terminal,
			then: terminal.then.bind(terminal),
		};
		return builder;
	};
	mocks.select.mockImplementation(chain);
}

function uniqueViolation() {
	return Object.assign(new Error("duplicate key"), { code: "23505" });
}

describe("swarm feature", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.revokeAgentRuntimes.mockResolvedValue(undefined);
	});

	it("composes handles from the owner username and falls back to the owner id", () => {
		expect(composeHandle({ username: "tony", id: userId }, "parser-x9q2")).toBe("tony/parser-x9q2");
		expect(composeHandle({ username: null, id: userId }, "parser-x9q2")).toBe(`${userId}/parser-x9q2`);
	});

	it("lets the owning human and active orchestrators manage, but not workers", () => {
		expect(canManageSwarm({ agent: null }, null)).toBe(true);
		expect(canManageSwarm({ agent: orchestrator }, member())).toBe(true);
		expect(canManageSwarm({ agent: orchestrator }, member({ status: "removed" }))).toBe(false);
		expect(canManageSwarm({ agent: orchestrator }, member({ kind: "worker", role: "parser" }))).toBe(false);
		expect(canManageSwarm({ agent: orchestrator }, null)).toBe(false);
	});

	it("creates a swarm and enrolls an agent creator as orchestrator in one transaction", async () => {
		const inserted: unknown[] = [];
		mocks.transaction.mockImplementation(async (operation) =>
			operation({
				insert: (table: { [key: symbol]: unknown }) => ({
					values: (values: unknown) => ({
						returning: async () => {
							inserted.push(values);
							return [inserted.length === 1 ? swarm : member()];
						},
					}),
				}),
			}),
		);

		const result = await createSwarm({ ownerUserId: userId, name: "checkout-fix", creator: orchestrator });

		expect(result.ok).toBe(true);
		expect(inserted).toEqual([
			{ ownerUserId: userId, name: "checkout-fix", createdBy: orchestratorId },
			expect.objectContaining({ swarmId, agentProfileId: orchestratorId, kind: "orchestrator", role: "orchestrator" }),
		]);
	});

	it("reports a clash for a supplied name and retries a generated one", async () => {
		mocks.transaction.mockRejectedValueOnce(uniqueViolation());
		const clash = await createSwarm({ ownerUserId: userId, name: "checkout-fix", creator: null });
		expect(clash).toMatchObject({ ok: false, error: "swarm_name_taken", status: 409 });

		const names: string[] = [];
		mocks.transaction
			.mockRejectedValueOnce(uniqueViolation())
			.mockImplementation(async (operation) =>
				operation({
					insert: () => ({
						values: (values: { name: string }) => ({
							returning: async () => {
								names.push(values.name);
								return [{ ...swarm, name: values.name }];
							},
						}),
					}),
				}),
			);
		const generated = await createSwarm({ ownerUserId: userId, creator: null });
		expect(generated.ok).toBe(true);
		expect(names).toHaveLength(1);
		expect(names[0]).toMatch(/^swarm-[a-z2-9]{4}$/);
	});

	it("loads a swarm for the owner, an active member, and nobody else", async () => {
		mocks.swarmFindFirst.mockResolvedValue(swarm);

		mocks.memberFindFirst.mockResolvedValue(member());
		expect(await loadSwarmForCaller(swarmId, { userId, agent: orchestrator })).toMatchObject({ ok: true });

		mocks.memberFindFirst.mockResolvedValue(member({ status: "removed" }));
		expect(await loadSwarmForCaller(swarmId, { userId: otherUserId, agent: { ...orchestrator, userId: otherUserId } })).toMatchObject({
			ok: false,
			error: "swarm_not_found",
		});

		expect(await loadSwarmForCaller(swarmId, { userId, agent: null })).toMatchObject({ ok: true, membership: null });
		expect(await loadSwarmForCaller(swarmId, { userId: otherUserId, agent: null })).toMatchObject({ ok: false });

		mocks.swarmFindFirst.mockResolvedValue(undefined);
		expect(await loadSwarmForCaller(swarmId, { userId, agent: null })).toMatchObject({ ok: false, status: 404 });
	});

	it("refuses enrollment of agents the owner does not control and into ended swarms", async () => {
		queueSelects([[{ id: workerId, userId: otherUserId }]]);
		expect(
			await enrollSwarmMember({ swarm, agentProfileId: workerId, role: "parser", kind: "worker", createdBySwarm: false }),
		).toMatchObject({ ok: false, error: "not_owned", status: 403 });

		expect(
			await enrollSwarmMember({
				swarm: { ...swarm, status: "ended" },
				agentProfileId: workerId,
				role: "parser",
				kind: "worker",
				createdBySwarm: false,
			}),
		).toMatchObject({ ok: false, error: "swarm_ended" });
	});

	it("returns an existing active member idempotently and rejects role or worker conflicts", async () => {
		const existing = member({ agentProfileId: workerId, kind: "worker", role: "parser" });
		queueSelects([[{ id: workerId, userId }], [existing]]);
		expect(
			await enrollSwarmMember({ swarm, agentProfileId: workerId, role: "parser", kind: "worker", createdBySwarm: true }),
		).toEqual({ ok: true, member: existing, created: false });

		queueSelects([[{ id: workerId, userId }], [existing]]);
		expect(
			await enrollSwarmMember({ swarm, agentProfileId: workerId, role: "tester", kind: "worker", createdBySwarm: true }),
		).toMatchObject({ ok: false, error: "swarm_member_conflict" });

		queueSelects([[{ id: workerId, userId }], [], [{ id: "someone" }]]);
		expect(
			await enrollSwarmMember({ swarm, agentProfileId: workerId, role: "parser", kind: "worker", createdBySwarm: true }),
		).toMatchObject({ ok: false, error: "swarm_role_taken" });

		queueSelects([[{ id: workerId, userId }], [], [], [{ id: "elsewhere" }]]);
		expect(
			await enrollSwarmMember({ swarm, agentProfileId: workerId, role: "parser", kind: "worker", createdBySwarm: true }),
		).toMatchObject({ ok: false, error: "worker_busy" });

		queueSelects([[{ id: workerId, userId }], [], [], [], [{ total: MAX_SWARM_WORKERS }]]);
		expect(
			await enrollSwarmMember({ swarm, agentProfileId: workerId, role: "parser", kind: "worker", createdBySwarm: true }),
		).toMatchObject({ ok: false, error: "swarm_full" });
	});

	it("inserts a new worker once every check passes", async () => {
		const values = vi.fn().mockReturnValue({
			returning: async () => [member({ agentProfileId: workerId, kind: "worker", role: "parser", createdBySwarm: true })],
		});
		queueSelects([[{ id: workerId, userId }], [], [], [], [{ total: 2 }]]);

		const result = await enrollSwarmMember({
			database: { select: mocks.select, insert: () => ({ values }) } as never,
			swarm,
			agentProfileId: workerId,
			role: "parser",
			kind: "worker",
			createdBySwarm: true,
		});

		expect(result).toMatchObject({ ok: true, created: true, member: { role: "parser" } });
		expect(values).toHaveBeenCalledWith({
			swarmId,
			agentProfileId: workerId,
			ownerUserId: userId,
			kind: "worker",
			role: "parser",
			createdBySwarm: true,
		});
	});

	it("revokes the runtime only for workers the swarm created", async () => {
		const where = vi.fn().mockResolvedValue(undefined);
		mocks.update.mockReturnValue({ set: () => ({ where }) });

		queueSelects([[{ agentAuthId: "runtime-worker" }]]);
		const created = await removeSwarmMember(
			member({ agentProfileId: workerId, kind: "worker", role: "parser", createdBySwarm: true }),
			"removed",
		);
		expect(created).toEqual({ runtimeRevoked: true });
		expect(mocks.revokeAgentRuntimes).toHaveBeenCalledWith(["runtime-worker"]);

		mocks.revokeAgentRuntimes.mockClear();
		const enrolled = await removeSwarmMember(
			member({ agentProfileId: workerId, kind: "worker", role: "tester", createdBySwarm: false }),
			"left",
		);
		expect(enrolled).toEqual({ runtimeRevoked: false });
		expect(mocks.revokeAgentRuntimes).not.toHaveBeenCalled();
	});

	it("ends a swarm by removing members and revoking swarm-created worker runtimes", async () => {
		const active = [
			member(),
			member({ id: "m2", agentProfileId: workerId, kind: "worker", role: "parser", createdBySwarm: true }),
			member({ id: "m3", agentProfileId: "persistent-1", kind: "worker", role: "reviewer", createdBySwarm: false }),
		];
		queueSelects([active, [{ agentAuthId: "runtime-worker" }]]);
		mocks.transaction.mockImplementation(async (operation) =>
			operation({
				update: () => ({
					set: () => ({
						where: () => ({ returning: async () => [{ ...swarm, status: "ended" }] }),
					}),
				}),
			}),
		);

		const result = await endSwarm(swarm);

		expect(result).toMatchObject({ swarm: { status: "ended" }, removedMembers: 3, revokedRuntimes: 1 });
		expect(mocks.revokeAgentRuntimes).toHaveBeenCalledWith(["runtime-worker"]);
	});

	it("treats agents as peers only when both are active in the same active swarm", async () => {
		queueSelects([[{ swarmId }, { swarmId }]]);
		expect(await areActiveSwarmPeers(orchestratorId, workerId)).toBe(true);

		queueSelects([[{ swarmId }, { swarmId: "other" }]]);
		expect(await areActiveSwarmPeers(orchestratorId, workerId)).toBe(false);

		queueSelects([[]]);
		expect(await areActiveSwarmPeers(orchestratorId, workerId)).toBe(false);
	});
});
