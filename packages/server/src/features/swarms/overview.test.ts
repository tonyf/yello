import { expect, test, vi } from "vitest";
import { summarizeSwarmMembers } from "./overview";

test("batches and deduplicates presence while counting each swarm independently", async () => {
	const rows = Array.from({ length: 101 }, (_, i) => ({
		swarmId: "large",
		agentProfileId: String(i),
		name: `Agent ${i}`,
	}));

	rows.push({ swarmId: "other", agentProfileId: "0", name: "Agent 0" });

	const read = vi.fn(async ({ agentIds }: { agentIds: string[] }) => ({
		available: true,
		asOf: "2026-09-05T00:00:00Z",
		snapshots: agentIds.map((agentId) => ({ agentId, status: "online" as const, state: null })),
	}));

	const results = await summarizeSwarmMembers(rows, read);
	expect(read.mock.calls.map(([input]) => input.agentIds.length)).toEqual([100, 1]);
	expect(results.get("large")).toMatchObject({ memberCount: 101, online: 101, offline: 0, unknown: 0 });
	expect(results.get("large")?.members).toHaveLength(3);
	expect(results.get("other")).toMatchObject({ memberCount: 1, online: 1 });
});

test("unavailable or missing presence is unknown, never offline", async () => {
	const rows = [{ swarmId: "s", agentProfileId: "a", name: "A" }];

	const unavailable = await summarizeSwarmMembers(rows, async () => ({
		available: false,
		asOf: "2026-09-05T00:00:00Z",
		snapshots: [{ agentId: "a", status: "offline", state: null }],
	}));

	expect(unavailable.get("s")).toMatchObject({ online: 0, offline: 0, unknown: 1 });

	const missing = await summarizeSwarmMembers(rows, async () => ({
		available: true,
		asOf: "2026-09-05T00:00:00Z",
		snapshots: [],
	}));

	expect(missing.get("s")?.unknown).toBe(1);
});

test("empty swarms do not query presence", async () => {
	const read = vi.fn();
	expect((await summarizeSwarmMembers([], read)).size).toBe(0);
	expect(read).not.toHaveBeenCalled();
});
