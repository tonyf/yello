import { describe, expect, it } from "vitest";
import {
	activityBuckets,
	activityParticipants,
	activitySources,
	EMPTY_ACTIVITY_FILTERS,
	filterActivity,
	type ActivityEntry,
} from "./activity";

const from = "2026-09-15T12:07:00.000Z",
	to = "2026-09-15T13:07:00.000Z";

function entry(id: string, at: string, kind: "chat" | "swarm" = "chat"): ActivityEntry {
	return {
		id,
		occurredAt: at,
		kind: kind === "chat" ? "message" : "post",
		source: { id: kind, kind, name: kind === "chat" ? "Coordinator ↔ Reviewer" : "Release" },
		from: { id: "a", name: "Coordinator", kind: "agent", image: null },
		to: {
			id: kind === "chat" ? "b" : "swarm",
			name: kind === "chat" ? "Reviewer" : "Release",
			kind: kind === "chat" ? "agent" : "swarm",
			image: null,
		},
		preview: "Build passed",
		truncated: false,
	};
}

describe("Activity view data", () => {
	it("combines text, sender or recipient, source and kind filters without changing order", () => {
		const entries = [entry("one", from), entry("two", to, "swarm")];
		expect(
			filterActivity(entries, { ...EMPTY_ACTIVITY_FILTERS, agent: "b", search: "BUILD" }).map((e) => e.id),
		).toEqual(["one"]);
		expect(
			filterActivity(entries, { ...EMPTY_ACTIVITY_FILTERS, kind: "swarm", search: " release " }).map((e) => e.id),
		).toEqual(["two"]);
		expect(
			filterActivity(entries, { ...EMPTY_ACTIVITY_FILTERS, source: "chat", agent: "a" }).map((e) => e.id),
		).toEqual(["one"]);
		expect(filterActivity(entries, { ...EMPTY_ACTIVITY_FILTERS, search: "not here" })).toEqual([]);
	});
	it("zero-fills stable intervals and counts boundaries exactly once, including the snapshot end", () => {
		const entries = [
			entry("start", from),
			entry("edge", "2026-09-15T12:10:00.000Z", "swarm"),
			entry("end", to),
			entry("before", "2026-09-15T12:06:59.999Z"),
			entry("after", "2026-09-15T13:07:00.001Z"),
		];

		const buckets = activityBuckets(entries, from, to, "1h");
		expect(buckets).toHaveLength(13);
		expect(buckets[0]).toMatchObject({ chat: 1, swarm: 0 });
		expect(buckets[1]).toMatchObject({ chat: 0, swarm: 1 });
		expect(buckets[2]).toMatchObject({ chat: 0, swarm: 0 });
		expect(buckets.at(-1)).toMatchObject({ chat: 1, swarm: 0 });
		expect(buckets.reduce((sum, b) => sum + b.chat + b.swarm, 0)).toBe(3);
		const refreshed = activityBuckets([], "2026-09-15T12:07:30.000Z", "2026-09-15T13:07:30.000Z", "1h");
		expect(refreshed.map((b) => b.from)).toEqual(buckets.map((b) => b.from));
	});
	it("counts agents on either side without counting people or swarms as agents", () => {
		const human = {
			...entry("human", to, "swarm"),
			from: { id: "person", name: "Alice", kind: "person" as const, image: null },
		};

		expect(activityParticipants([entry("a", from), entry("b", to, "swarm"), human]).map((a) => a.id)).toEqual([
			"a",
			"b",
		]);
		expect(activitySources([entry("a", from), entry("b", to, "swarm"), human]).map((s) => s.count)).toEqual([2, 1]);
	});
});
