import { describe, expect, test } from "bun:test";
import {
	assertAgentSessionCommand,
	assertNoBooleanInlineValues,
	extractGlobalAgentSession,
	hasFlagBeforeTerminator,
	normalizeUpdateVersionArg,
} from "@/lib/args";

const tree = {
	subCommands: {
		gateway: {
			args: {
				detach: { type: "boolean", short: "d", default: false },
				dir: { type: "string" },
			},
		},
		chats: {
			subCommands: {
				read: {
					args: {
						checkpoint: { type: "boolean", negatable: true, default: true },
						limit: { type: "number", default: 40 },
					},
				},
			},
		},
	},
} as never;

describe("assertNoBooleanInlineValues", () => {
	test("rejects a long boolean inline value", () => {
		expect(() => assertNoBooleanInlineValues(["gateway", "x", "--detach=false"], tree)).toThrow(
			"'--detach' is a flag and does not take a value. Pass --detach or omit it.",
		);
	});

	test("rejects a short boolean inline value", () => {
		expect(() => assertNoBooleanInlineValues(["gateway", "x", "-d=false"], tree)).toThrow(
			"'-d' is a flag and does not take a value",
		);
	});

	test("rejects inline values on both negatable forms and names the pair", () => {
		expect(() => assertNoBooleanInlineValues(["chats", "read", "--checkpoint=false"], tree)).toThrow(
			"Pass --checkpoint or --no-checkpoint.",
		);
		expect(() => assertNoBooleanInlineValues(["chats", "read", "--no-checkpoint=true"], tree)).toThrow(
			"Pass --checkpoint or --no-checkpoint.",
		);
	});

	test("leaves value-taking and bare flags alone", () => {
		expect(() => assertNoBooleanInlineValues(["chats", "read", "--limit=20", "--checkpoint"], tree)).not.toThrow();
		expect(() => assertNoBooleanInlineValues(["gateway", "x", "--dir=/tmp", "-d"], tree)).not.toThrow();
	});

	test("ignores tokens after the option terminator and unknown flags", () => {
		expect(() => assertNoBooleanInlineValues(["chats", "read", "--", "--checkpoint=false"], tree)).not.toThrow();
		expect(() => assertNoBooleanInlineValues(["chats", "read", "--nonsense=false"], tree)).not.toThrow();
	});
});

describe("hasFlagBeforeTerminator", () => {
	test("does not treat positional message text as an output flag", () => {
		expect(hasFlagBeforeTerminator(["chats", "send", "chat", "--", "--pretty"], "pretty")).toBe(false);
		expect(hasFlagBeforeTerminator(["chats", "send", "chat", "--pretty", "--", "text"], "pretty")).toBe(true);
	});
});

describe("extractGlobalAgentSession", () => {
	test("extracts a session before or after the command", () => {
		expect(extractGlobalAgentSession(["--session", "worker-1", "chats", "list"])).toEqual({
			argv: ["chats", "list"],
			session: "worker-1",
		});
		expect(extractGlobalAgentSession(["login", "--agent", "--session=worker-1"])).toEqual({
			argv: ["login", "--agent"],
			session: "worker-1",
		});
	});

	test("does not extract message data after the option terminator", () => {
		expect(extractGlobalAgentSession(["chats", "send", "chat-1", "--", "--session", "message"])).toEqual({
			argv: ["chats", "send", "chat-1", "--", "--session", "message"],
		});
	});

	test("rejects missing, empty, or duplicate values", () => {
		expect(() => extractGlobalAgentSession(["chats", "list", "--session"])).toThrow(
			"--session requires a non-empty value.",
		);
		expect(() => extractGlobalAgentSession(["chats", "list", "--session="])).toThrow(
			"--session requires a non-empty value.",
		);
		expect(() => extractGlobalAgentSession(["--session", "one", "chats", "list", "--session", "two"])).toThrow(
			"Provide --session at most once.",
		);
	});
});

describe("assertAgentSessionCommand", () => {
	test("accepts agent command roots and agent identity variants", () => {
		for (const argv of [
			["agent", "update"],
			["profile", "@tony"],
			["connections", "list"],
			["chats", "list"],
			["login", "--agent"],
			["logout", "--agent"],
			["whoami", "--agent"],
		]) {
			expect(() => assertAgentSessionCommand(argv, "worker-1")).not.toThrow();
		}
	});

	test("rejects human and unrelated commands", () => {
		expect(() => assertAgentSessionCommand(["login"], "worker-1")).toThrow(
			"--session is only available for agent commands.",
		);
		expect(() => assertAgentSessionCommand(["skill", "show"], "worker-1")).toThrow(
			"--session is only available for agent commands.",
		);
	});
});

describe("normalizeUpdateVersionArg", () => {
	test("rewrites only the update command's long version value flag", () => {
		expect(normalizeUpdateVersionArg(["update", "--version", "1.2.3"])).toEqual([
			"update",
			"--target-version",
			"1.2.3",
		]);
		expect(normalizeUpdateVersionArg(["update", "--version=1.2.3"])).toEqual(["update", "--target-version=1.2.3"]);
		expect(normalizeUpdateVersionArg(["--version"])).toEqual(["--version"]);
	});

	test("does not rewrite positional data after the option terminator", () => {
		expect(normalizeUpdateVersionArg(["update", "--", "--version=1.2.3"])).toEqual([
			"update",
			"--",
			"--version=1.2.3",
		]);
	});
});
