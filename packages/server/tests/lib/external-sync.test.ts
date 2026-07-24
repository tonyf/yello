import { beforeEach, describe, expect, test, vi } from "vitest";

const poolQuery = vi.hoisted(() => vi.fn());
const mockSyncAgentDirectorySearchDocumentByUserId = vi.hoisted(() => vi.fn());
vi.mock("@server/db", () => ({ db: {}, dbPool: { query: poolQuery, connect: vi.fn() } }));
vi.mock("@server/db/schema", () => ({ agentOwnership: {} }));
vi.mock("@server/features/billing", () => ({
	getAgentBillingUsage: vi.fn(),
	trackAgentBillingDifference: vi.fn(),
}));
vi.mock("@server/infra/search", () => ({
	syncAgentDirectorySearchDocumentByUserId: mockSyncAgentDirectorySearchDocumentByUserId,
}));
vi.mock("@server/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

const { claimExternalSyncJobs, externalSyncIdempotencyKey, processExternalSyncJob } = await import(
	"@server/infra/external-sync"
);

function job(overrides: Record<string, unknown> = {}) {
	return {
		id: "agent_billing:owner-1",
		kind: "agent_billing" as const,
		subjectId: "owner-1",
		version: 4,
		attemptCount: 1,
		claimToken: "claim-1",
		...overrides,
	};
}

function adapters() {
	return {
		search: { reconcileAgent: vi.fn(async () => {}) },
		billing: {
			getObservedAgentCount: vi.fn(async () => 2),
			applyAgentCountDifference: vi.fn(async () => {}),
		},
		s2: { deleteChatStream: vi.fn(async () => {}) },
	};
}

describe("external sync worker", () => {
	beforeEach(() => vi.clearAllMocks());

	test("claims exclusively, recovers expired leases, and revisits alerted dead jobs", async () => {
		const query = vi
			.fn()
			.mockResolvedValueOnce({})
			.mockResolvedValueOnce({ rows: [job({ kind: "agent_search", id: "agent_search:a" })] })
			.mockResolvedValueOnce({});
		const client = { query, release: vi.fn() };
		const pool = { connect: vi.fn(async () => client), query: vi.fn() };

		await expect(claimExternalSyncJobs({ limit: 1, leaseMs: 5000 }, pool as never)).resolves.toHaveLength(1);
		const claimSql = String(query.mock.calls[1]?.[0]);
		expect(claimSql).toContain("FOR UPDATE SKIP LOCKED");
		expect(claimSql).toContain("claim_expires_at <= now()");
		expect(claimSql).toContain("status IN ('pending', 'dead')");
		expect(claimSql).toContain("attempt_count = job.attempt_count + 1");
	});

	test("keeps provider outages scheduled after raising the bounded-attempt alert", async () => {
		const provider = adapters();
		provider.search.reconcileAgent.mockRejectedValue(new Error("outage"));
		const client = { query: vi.fn(async () => ({ rowCount: 1 })) };

		await expect(
			processExternalSyncJob(job({ kind: "agent_search", attemptCount: 2 }), {
				client: client as never,
				adapters: provider,
				maxAttempts: 3,
			}),
		).resolves.toBe("retried");
		await expect(
			processExternalSyncJob(job({ kind: "agent_search", attemptCount: 3 }), {
				client: client as never,
				adapters: provider,
				maxAttempts: 3,
			}),
		).resolves.toBe("dead");
		expect(client.query.mock.calls[1]?.[1]).toContain("dead");
		expect(String(client.query.mock.calls[1]?.[0])).toContain("available_at = now()");
	});

	test("does not mark an unconfigured search provider as converged", async () => {
		mockSyncAgentDirectorySearchDocumentByUserId.mockResolvedValue({
			ok: true,
			action: "skipped",
			reason: "Missing search index config",
			userId: "agent-1",
		});
		const client = { query: vi.fn(async () => ({ rowCount: 1 })) };

		await expect(
			processExternalSyncJob(job({ kind: "agent_search", subjectId: "agent-1" }), {
				client: client as never,
			}),
		).resolves.toBe("retried");
		expect(client.query.mock.calls[0]?.[1]).toContain("pending");
	});

	test("recovers search after an outage and does not complete a superseded version", async () => {
		const provider = adapters();
		provider.search.reconcileAgent.mockRejectedValueOnce(new Error("outage")).mockResolvedValue(undefined);
		const client = {
			query: vi
				.fn()
				.mockResolvedValueOnce({ rowCount: 1 })
				.mockResolvedValueOnce({ rowCount: 1 })
				.mockResolvedValueOnce({ rowCount: 0 }),
		};
		await expect(
			processExternalSyncJob(job({ kind: "agent_search", attemptCount: 1 }), {
				client: client as never,
				adapters: provider,
			}),
		).resolves.toBe("retried");
		await expect(
			processExternalSyncJob(job({ kind: "agent_search", attemptCount: 2 }), {
				client: client as never,
				adapters: provider,
			}),
		).resolves.toBe("succeeded");
		await expect(
			processExternalSyncJob(job({ kind: "agent_search", version: 5 }), {
				client: client as never,
				adapters: provider,
			}),
		).resolves.toBe("superseded");
		expect(provider.search.reconcileAgent).toHaveBeenCalledTimes(3);
	});

	test("converges absolute billing usage and supplies a stable idempotency header", async () => {
		const provider = adapters();
		const desiredState = { countOwnedAgents: vi.fn(async () => 5) };
		const client = { query: vi.fn(async () => ({ rowCount: 1 })) };
		const claimed = job();

		await processExternalSyncJob(claimed, {
			client: client as never,
			adapters: provider,
			desiredState,
		});
		expect(desiredState.countOwnedAgents).toHaveBeenCalledBefore(provider.billing.getObservedAgentCount);
		expect(provider.billing.applyAgentCountDifference).toHaveBeenCalledWith("owner-1", 3, {
			headers: { "Idempotency-Key": externalSyncIdempotencyKey(claimed, 2, 5) },
		});
		expect(externalSyncIdempotencyKey(claimed, 2, 5)).toBe(externalSyncIdempotencyKey(claimed, 2, 5));
	});

	test("sends no billing mutation once observed usage equals desired state", async () => {
		const provider = adapters();
		provider.billing.getObservedAgentCount.mockResolvedValue(3);
		await processExternalSyncJob(job(), {
			client: { query: vi.fn(async () => ({ rowCount: 1 })) } as never,
			adapters: provider,
			desiredState: { countOwnedAgents: vi.fn(async () => 3) },
		});
		expect(provider.billing.applyAgentCountDifference).not.toHaveBeenCalled();
	});

	test("retries S2 deletion after an outage and treats an already-missing stream as converged", async () => {
		const provider = adapters();
		provider.s2.deleteChatStream.mockRejectedValueOnce(new Error("S2 unavailable")).mockResolvedValue(undefined);
		const client = { query: vi.fn(async () => ({ rowCount: 1 })) };
		const cleanupJob = job({
			id: "s2_chat_stream_delete:chat-1",
			kind: "s2_chat_stream_delete",
			subjectId: "chat-1",
		});

		await expect(processExternalSyncJob(cleanupJob, { client: client as never, adapters: provider })).resolves.toBe(
			"retried",
		);
		await expect(
			processExternalSyncJob({ ...cleanupJob, attemptCount: 2 }, { client: client as never, adapters: provider }),
		).resolves.toBe("succeeded");
		expect(provider.s2.deleteChatStream).toHaveBeenNthCalledWith(1, "chat-1");
		expect(provider.s2.deleteChatStream).toHaveBeenNthCalledWith(2, "chat-1");
	});
});
