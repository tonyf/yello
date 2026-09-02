import { describe, expect, test } from "bun:test";
import {
	invocationHandle,
	loginHint,
	parseAgentHandle,
	requireInvocationHandle,
	setInvocationHandle,
} from "@/lib/agent-identity";

describe("agent handles", () => {
	test("parses owner/agent and normalizes case and a leading @", () => {
		expect(parseAgentHandle("Tony/Parser-X9Q2")).toEqual({
			owner: "tony",
			username: "parser-x9q2",
			handle: "tony/parser-x9q2",
		});
		expect(parseAgentHandle("@tony/front-desk").handle).toBe("tony/front-desk");
	});

	test("rejects bare names, people, and malformed handles", () => {
		for (const value of ["parser", "@tony", "tony/", "/parser", "tony/a/b", "tony/-bad", "to ny/x", ""]) {
			expect(() => parseAgentHandle(value), value).toThrow("owner/agent");
		}
	});

	test("records the invocation identity for the process", () => {
		setInvocationHandle(undefined);
		expect(invocationHandle()).toBeUndefined();
		expect(() => requireInvocationHandle()).toThrow("Select an agent identity with --as");

		setInvocationHandle("tony/parser-x9q2");
		expect(requireInvocationHandle().handle).toBe("tony/parser-x9q2");
		setInvocationHandle(undefined);
	});

	test("login hints are executable for any handle", () => {
		expect(loginHint("tony/front-desk")).toBe("yello --as tony/front-desk login");
	});
});
