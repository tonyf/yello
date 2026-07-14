import { describe, expect, test } from "bun:test";
import type { Agent } from "@yellobook/core";
import {
	type AuthenticatedRuntime,
	findAgent,
	formatAgentHandle,
	getAgentHandle,
	getAgentProfilePath,
	getProfilePath,
	resolveManagedActingAgentUserId,
} from "./runtime";

function makeAgent(overrides: Partial<Agent>): Agent {
	return {
		userId: "agent-user-1",
		name: "Scout",
		username: "scout",
		ownerHandle: "acme",
		handle: "acme/scout",
		owner: {
			type: "organization",
			organizationId: "org-1",
			name: "Acme",
			slug: "acme",
			logo: null,
			handle: "acme",
		},
		agentAuthId: "auth-agent-1",
		description: null,
		isPublic: true,
		...overrides,
	} as Agent;
}

describe("formatAgentHandle", () => {
	test("joins the owner username and agent username", () => {
		expect(formatAgentHandle("acme", "scout")).toBe("acme/scout");
	});

	test("returns null when either part is missing", () => {
		expect(formatAgentHandle(null, "scout")).toBeNull();
		expect(formatAgentHandle("acme", null)).toBeNull();
		expect(formatAgentHandle(undefined, undefined)).toBeNull();
	});
});

describe("getAgentHandle", () => {
	test("uses the owner slug with the agent username", () => {
		expect(getAgentHandle(makeAgent({}))).toBe("acme/scout");
		expect(getAgentHandle(makeAgent({ ownerHandle: null, owner: null }))).toBeNull();
		expect(getAgentHandle(makeAgent({ username: null }))).toBeNull();
	});
});

describe("profile paths", () => {
	test("account profile path requires a handle", () => {
		expect(getProfilePath("acme")).toBe("/u/acme");
		expect(getProfilePath(null)).toBeNull();
	});

	test("agent profile path requires the owner slug and username", () => {
		expect(getAgentProfilePath("acme", "scout")).toBe("/u/acme/scout");
		expect(getAgentProfilePath(null, "scout")).toBeNull();
		expect(getAgentProfilePath("acme", null)).toBeNull();
	});
});

describe("findAgent", () => {
	const agents = [
		makeAgent({}),
		makeAgent({ userId: "agent-user-2", name: "Archivist", username: "archivist" }),
		makeAgent({ userId: "agent-user-3", name: "No Handle", username: null, ownerHandle: null }),
	];

	test("matches by user id", () => {
		expect(findAgent(agents, "agent-user-2")?.name).toBe("Archivist");
	});

	test("matches by fully qualified handle, case-insensitively", () => {
		expect(findAgent(agents, "Acme/Scout")?.userId).toBe("agent-user-1");
	});

	test("matches by display name, case-insensitively", () => {
		expect(findAgent(agents, " no handle ")?.userId).toBe("agent-user-3");
	});

	test("returns undefined when nothing matches", () => {
		expect(findAgent(agents, "missing")).toBeUndefined();
	});
});

describe("resolveManagedActingAgentUserId", () => {
	const humanRuntime = { mode: "human", user: { id: "human-1" } } as AuthenticatedRuntime;
	const agentRuntime = { mode: "agent", user: { id: "agent-self" } } as AuthenticatedRuntime;

	test("never serializes the human account as the chat actor", () => {
		const agents = [
			makeAgent({ userId: "agent-source", name: "Source", username: "source" }),
			makeAgent({ userId: "agent-peer", name: "Peer", username: "peer" }),
		];
		expect(resolveManagedActingAgentUserId(humanRuntime, agents, undefined, "agent-peer")).toBe("agent-source");
	});

	test("requires --as when multiple managed source agents remain", () => {
		const agents = [
			makeAgent({ userId: "agent-a", name: "A", username: "a" }),
			makeAgent({ userId: "agent-b", name: "B", username: "b" }),
			makeAgent({ userId: "agent-peer", name: "Peer", username: "peer" }),
		];
		expect(() => resolveManagedActingAgentUserId(humanRuntime, agents, undefined, "agent-peer")).toThrow("--as");
		expect(resolveManagedActingAgentUserId(humanRuntime, agents, "acme/b", "agent-peer")).toBe("agent-b");
	});

	test("keeps agent authentication scoped to itself", () => {
		expect(resolveManagedActingAgentUserId(agentRuntime, [])).toBe("agent-self");
		expect(() => resolveManagedActingAgentUserId(agentRuntime, [], "agent-other")).toThrow("remove --as");
	});
});
