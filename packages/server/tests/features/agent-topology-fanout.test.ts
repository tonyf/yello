import { describe, expect, test } from "vitest";
import {
	addPresenceInvalidationListener,
	invalidateAgentTopology,
	type PresenceInvalidationEvent,
} from "../../src/features/presence/fanout";

describe("agent topology fanout", () => {
	test("notifies local SSE subscribers when chat membership changes", async () => {
		const events: PresenceInvalidationEvent[] = [];
		const cleanup = addPresenceInvalidationListener((event) => events.push(event));
		try {
			await invalidateAgentTopology(["agent-1", "agent-2", "agent-1"]);
		} finally {
			cleanup();
		}

		expect(events).toHaveLength(2);
		expect(events.map((event) => event.agentId)).toEqual(["agent-1", "agent-2"]);
		expect(events.every((event) => event.topologyChanged === true)).toBe(true);
	});
});
