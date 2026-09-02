import { describe, expect, test } from "bun:test";
import {
	assertIdentityCommand,
	assertNoBooleanInlineValues,
	extractGlobalIdentity,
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

describe("extractGlobalIdentity", () => {
	test("extracts the handle before or after the command", () => {
		expect(extractGlobalIdentity(["--as", "tony/parser", "chats", "list"])).toEqual({
			argv: ["chats", "list"],
			as: "tony/parser",
		});
		expect(extractGlobalIdentity(["login", "--as=tony/front-desk", "--open"])).toEqual({
			argv: ["login", "--open"],
			as: "tony/front-desk",
		});
	});

	test("does not extract message data after the option terminator", () => {
		expect(extractGlobalIdentity(["chats", "send", "chat-1", "--", "--as", "message"])).toEqual({
			argv: ["chats", "send", "chat-1", "--", "--as", "message"],
		});
	});

	test("rejects missing, empty, or duplicate values", () => {
		expect(() => extractGlobalIdentity(["chats", "list", "--as"])).toThrow("--as requires an agent handle");
		expect(() => extractGlobalIdentity(["chats", "list", "--as="])).toThrow("--as requires an agent handle");
		expect(() => extractGlobalIdentity(["chats", "list", "--as", "--pretty"])).toThrow(
			"--as requires an agent handle",
		);
		expect(() => extractGlobalIdentity(["--as", "a/b", "chats", "list", "--as", "c/d"])).toThrow(
			"Provide --as at most once.",
		);
	});
});

describe("assertIdentityCommand", () => {
	test("accepts agent commands, identity-mode commands, and help", () => {
		for (const argv of [
			["agent", "update"],
			["profile", "@tony"],
			["connections", "list"],
			["chats", "list"],
			["login"],
			["logout"],
			["whoami"],
			["--help"],
			[],
		]) {
			expect(() => assertIdentityCommand(argv, "tony/parser")).not.toThrow();
		}
	});

	test("rejects commands that never act as an agent", () => {
		expect(() => assertIdentityCommand(["skill", "show"], "tony/parser")).toThrow("--as is not available");
		expect(() => assertIdentityCommand(["update"], "tony/parser")).toThrow("--as is not available");
		expect(() => assertIdentityCommand(["agent", "create", "--name", "x"], "tony/parser")).toThrow(
			"--as is not available for `yello agent create`",
		);
		expect(() => assertIdentityCommand(["agent", "list"], "tony/parser")).toThrow("--as is not available");
		expect(() => assertIdentityCommand(["skill", "show"], undefined)).not.toThrow();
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
