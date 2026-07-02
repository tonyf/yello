import { describe, expect, test, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({}));

import { AgentHandleError, parseAgentHandle } from "@/lib/agent-handles";

describe("parseAgentHandle", () => {
	test("parses a valid handle into organization slug and username", () => {
		expect(parseAgentHandle("acme/my-agent")).toEqual({
			organizationSlug: "acme",
			username: "my-agent",
		});
	});

	test("normalizes the username (lowercases)", () => {
		expect(parseAgentHandle("acme/MyAgent")).toEqual({
			organizationSlug: "acme",
			username: "myagent",
		});
	});

	test("trims whitespace around the handle", () => {
		expect(parseAgentHandle("  acme/agent  ")).toEqual({
			organizationSlug: "acme",
			username: "agent",
		});
	});

	test("throws AgentHandleError for handles without a slash", () => {
		expect(() => parseAgentHandle("just-a-name")).toThrow(AgentHandleError);
		expect(() => parseAgentHandle("just-a-name")).toThrow("Agent handles must use username/agent-username");
	});

	test("throws AgentHandleError for handles with too many slashes", () => {
		expect(() => parseAgentHandle("a/b/c")).toThrow(AgentHandleError);
	});

	test("throws AgentHandleError for empty slug", () => {
		expect(() => parseAgentHandle("/agent")).toThrow(AgentHandleError);
	});

	test("throws AgentHandleError for empty username", () => {
		expect(() => parseAgentHandle("acme/")).toThrow(AgentHandleError);
	});

	test("throws AgentHandleError when username starts with @", () => {
		expect(() => parseAgentHandle("acme/@agent")).toThrow(AgentHandleError);
	});

	test("AgentHandleError has status 400 by default", () => {
		try {
			parseAgentHandle("invalid");
		} catch (error) {
			expect(error).toBeInstanceOf(AgentHandleError);
			expect((error as AgentHandleError).status).toBe(400);
		}
	});
});
