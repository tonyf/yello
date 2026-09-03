import { describe, expect, test } from "bun:test";
import {
	assertNoBooleanInlineValues,
	hasFlagBeforeTerminator,
	normalizeUpdateVersionArg,
	relocateIdentityFlag,
} from "@/lib/args";
import { invocationHandle, loginHint, parseAgentHandle, setInvocationHandle } from "@/lib/runtime";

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

describe("relocateIdentityFlag", () => {
	test("moves the handle behind the command tokens wherever it appears", () => {
		expect(relocateIdentityFlag(["--as", "tony/parser", "chats", "list"])).toEqual({
			argv: ["chats", "list", "--as", "tony/parser"],
			as: "tony/parser",
		});
		expect(relocateIdentityFlag(["login", "--as=tony/front-desk", "--open"])).toEqual({
			argv: ["login", "--open", "--as", "tony/front-desk"],
			as: "tony/front-desk",
		});
		expect(relocateIdentityFlag(["chats", "list"])).toEqual({ argv: ["chats", "list"] });
	});

	test("keeps message data after the option terminator in place", () => {
		expect(relocateIdentityFlag(["--as", "a/b", "chats", "send", "chat-1", "--", "--as", "message"])).toEqual({
			argv: ["chats", "send", "chat-1", "--as", "a/b", "--", "--as", "message"],
			as: "a/b",
		});
		expect(relocateIdentityFlag(["chats", "send", "chat-1", "--", "--as", "message"])).toEqual({
			argv: ["chats", "send", "chat-1", "--", "--as", "message"],
		});
	});

	test("rejects missing, empty, or duplicate values", () => {
		expect(() => relocateIdentityFlag(["chats", "list", "--as"])).toThrow("--as requires an agent handle");
		expect(() => relocateIdentityFlag(["chats", "list", "--as="])).toThrow("--as requires an agent handle");
		expect(() => relocateIdentityFlag(["chats", "list", "--as", "--pretty"])).toThrow(
			"--as requires an agent handle",
		);
		expect(() => relocateIdentityFlag(["--as", "a/b", "chats", "list", "--as", "c/d"])).toThrow(
			"Provide --as at most once.",
		);
	});
});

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
		setInvocationHandle("tony/parser-x9q2");
		expect(invocationHandle()?.handle).toBe("tony/parser-x9q2");
		setInvocationHandle(undefined);
		expect(loginHint("tony/front-desk")).toBe("yello --as tony/front-desk login");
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
