import { describe, expect, test } from "bun:test";
import type { Agent, Organization } from "@yellobook/core";
import {
	findAgent,
	formatAgentHandle,
	getAgentHandle,
	getAgentProfilePath,
	getOrganizationProfilePath,
} from "./runtime";

const org: Organization = { id: "org-1", name: "Acme", slug: "acme" } as Organization;
const orgWithoutSlug: Organization = { id: "org-2", name: "Slugless", slug: null } as Organization;

function makeAgent(overrides: Partial<Agent>): Agent {
	return {
		userId: "agent-user-1",
		name: "Scout",
		username: "scout",
		organizationSlug: "acme",
		...overrides,
	} as Agent;
}

describe("formatAgentHandle", () => {
	test("joins org slug and username", () => {
		expect(formatAgentHandle("acme", "scout")).toBe("acme/scout");
	});

	test("returns null when either part is missing", () => {
		expect(formatAgentHandle(null, "scout")).toBeNull();
		expect(formatAgentHandle("acme", null)).toBeNull();
		expect(formatAgentHandle(undefined, undefined)).toBeNull();
	});
});

describe("getAgentHandle", () => {
	test("uses the organization slug with the agent username", () => {
		expect(getAgentHandle(org, makeAgent({}))).toBe("acme/scout");
		expect(getAgentHandle(orgWithoutSlug, makeAgent({}))).toBeNull();
		expect(getAgentHandle(org, makeAgent({ username: null }))).toBeNull();
	});
});

describe("profile paths", () => {
	test("organization profile path requires a slug", () => {
		expect(getOrganizationProfilePath(org)).toBe("/organizations/acme");
		expect(getOrganizationProfilePath(orgWithoutSlug)).toBeNull();
	});

	test("agent profile path requires org slug and username", () => {
		expect(getAgentProfilePath(org, makeAgent({}))).toBe("/organizations/acme/scout");
		expect(getAgentProfilePath(orgWithoutSlug, makeAgent({}))).toBeNull();
		expect(getAgentProfilePath(org, makeAgent({ username: null }))).toBeNull();
	});
});

describe("findAgent", () => {
	const agents = [
		makeAgent({}),
		makeAgent({ userId: "agent-user-2", name: "Archivist", username: "archivist" }),
		makeAgent({ userId: "agent-user-3", name: "No Handle", username: null, organizationSlug: null }),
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
