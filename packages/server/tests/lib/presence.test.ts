import {
	createPresenceSession,
	deletePresenceSession,
	projectPresenceSnapshots,
	queryPresenceSnapshots,
	setPresenceAdapterForTest,
	upsertPresenceSession,
} from "@server/features/presence/presence";
import type { PresenceAdapter, PresenceSessionRecord } from "@server/features/presence/store";
import { afterEach, describe, expect, test, vi } from "vitest";

class MemoryPresenceAdapter implements PresenceAdapter {
	readonly sessions = new Map<string, Map<string, PresenceSessionRecord>>();

	async upsertSession(input: PresenceSessionRecord, options: { maxSessionsPerAgent: number }) {
		const agentSessions = this.sessions.get(input.agentId) ?? new Map<string, PresenceSessionRecord>();
		this.sessions.set(input.agentId, agentSessions);
		this.prune(input.agentId, input.updatedAtMs);
		if (!agentSessions.has(input.sessionId) && agentSessions.size >= options.maxSessionsPerAgent) {
			const oldest = [...agentSessions.values()].sort((a, b) => a.expiresAtMs - b.expiresAtMs)[0];
			if (oldest) agentSessions.delete(oldest.sessionId);
		}
		agentSessions.set(input.sessionId, input);
	}

	async deleteSession(input: { agentId: string; sessionId: string; nowMs: number }) {
		this.prune(input.agentId, input.nowMs);
		this.sessions.get(input.agentId)?.delete(input.sessionId);
	}

	async readAgentsSessions(input: { agentIds: string[]; nowMs: number }) {
		return new Map(
			input.agentIds.map((agentId) => {
				this.prune(agentId, input.nowMs);
				return [agentId, [...(this.sessions.get(agentId)?.values() ?? [])]];
			}),
		);
	}

	private prune(agentId: string, nowMs: number) {
		const agentSessions = this.sessions.get(agentId);
		if (!agentSessions) return;
		for (const session of agentSessions.values()) {
			if (session.expiresAtMs <= nowMs) agentSessions.delete(session.sessionId);
		}
	}
}

afterEach(() => {
	setPresenceAdapterForTest(null);
});

describe("presence projections", () => {
	test("aggregates multi-session state priority without exposing counts", () => {
		const sessions = new Map([
			[
				"agent-1",
				[
					record({ sessionId: "s1", agentId: "agent-1", state: "background", updatedAtMs: 100 }),
					record({ sessionId: "s2", agentId: "agent-1", state: "idle", updatedAtMs: 200 }),
					record({ sessionId: "s3", agentId: "agent-1", state: "active", updatedAtMs: 150 }),
				],
			],
		]);

		expect(
			projectPresenceSnapshots({
				agentIds: ["agent-1"],
				sessionsByAgent: sessions,
				available: true,
			}),
		).toEqual([{ agentId: "agent-1", status: "online", state: "active" }]);
	});

	test("prefers idle over background when no session is active", () => {
		const sessions = new Map([
			[
				"agent-1",
				[
					record({ sessionId: "s1", agentId: "agent-1", state: "background" }),
					record({ sessionId: "s2", agentId: "agent-1", state: "idle" }),
				],
			],
		]);

		expect(projectPresenceSnapshots({ agentIds: ["agent-1"], sessionsByAgent: sessions, available: true })).toEqual([
			{ agentId: "agent-1", status: "online", state: "idle" },
		]);
	});
});

describe("presence store seam", () => {
	test("cleans up expired sessions and returns offline only when the service is available", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		await createPresenceSession({ agentId: "agent-1", state: "active", nowMs: 1_000 });
		const live = await queryPresenceSnapshots({ agentIds: ["agent-1"], nowMs: 30_000 });
		expect(live.snapshots[0]?.status).toBe("online");

		const expired = await queryPresenceSnapshots({ agentIds: ["agent-1"], nowMs: 70_000 });
		expect(expired.available).toBe(true);
		expect(expired.snapshots[0]).toMatchObject({ agentId: "agent-1", status: "offline" });
	});

	test("enforces the per-agent session cap atomically through the adapter", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		for (let i = 0; i < 10; i++) {
			await upsertPresenceSession({
				sessionId: `session-${i}`,
				agentId: "agent-1",
				state: "active",
				nowMs: 1_000 + i,
			});
		}

		expect(adapter.sessions.get("agent-1")?.size).toBe(8);
		expect(adapter.sessions.get("agent-1")?.has("session-0")).toBe(false);
		expect(adapter.sessions.get("agent-1")?.has("session-1")).toBe(false);
	});

	test("degrades snapshots to unknown when store reads fail", async () => {
		setPresenceAdapterForTest({
			async upsertSession() {},
			async deleteSession() {},
			async readAgentsSessions() {
				throw new Error("redis down");
			},
		});

		const result = await queryPresenceSnapshots({ agentIds: ["agent-1", "agent-2"] });
		expect(result.available).toBe(false);
		expect(result.snapshots).toEqual([
			{ agentId: "agent-1", status: "unknown", state: null },
			{ agentId: "agent-2", status: "unknown", state: null },
		]);
	});

	test("delete is idempotent", async () => {
		const adapter = new MemoryPresenceAdapter();
		setPresenceAdapterForTest(adapter);

		await createPresenceSession({ agentId: "agent-1", nowMs: 1_000 });
		await deletePresenceSession({ sessionId: "missing", agentId: "agent-1", nowMs: 2_000 });
		expect(adapter.sessions.get("agent-1")?.size).toBe(1);
	});

	test("uses one bounded adapter batch for multi-agent queries", async () => {
		const adapter = new MemoryPresenceAdapter();
		const readAgentsSessions = vi.spyOn(adapter, "readAgentsSessions");
		setPresenceAdapterForTest(adapter);

		await queryPresenceSnapshots({ agentIds: ["agent-1", "agent-2", "agent-1"] });

		expect(readAgentsSessions).toHaveBeenCalledTimes(1);
		expect(readAgentsSessions).toHaveBeenCalledWith(
			{ agentIds: ["agent-1", "agent-2"], nowMs: expect.any(Number) },
			expect.any(Object),
		);
	});
});

function record(input: Partial<PresenceSessionRecord> & { sessionId: string; agentId: string }): PresenceSessionRecord {
	return {
		sessionId: input.sessionId,
		agentId: input.agentId,
		state: input.state ?? "active",
		createdAtMs: input.createdAtMs ?? 0,
		updatedAtMs: input.updatedAtMs ?? 0,
		expiresAtMs: input.expiresAtMs ?? 60_000,
	};
}
