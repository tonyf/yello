import { describe, expect, test } from "bun:test";
import { projectContactRequestActor } from "./request";

describe("contact request actor projection", () => {
	test("keeps a stable source identity when a request-only credential cannot read its profile", () => {
		expect(projectContactRequestActor(null, "agent-source")).toEqual({
			agentId: "agent-source",
			name: null,
			handle: null,
			username: null,
			owner: null,
		});
	});
});
