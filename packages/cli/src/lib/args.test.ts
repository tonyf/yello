import { describe, expect, test } from "bun:test";
import {
	assertNoBooleanInlineValues,
	extractIdentityArg,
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

describe("extractIdentityArg", () => {
	test("accepts --as before or after a command and leaves terminated arguments alone", () => {
		expect(extractIdentityArg(["--as", "alice/helper", "swarm", "list"])).toEqual({
			argv: ["swarm", "list"],
			handle: "alice/helper",
		});
		expect(extractIdentityArg(["swarm", "list", "--as=alice/helper", "--", "--as", "text"])).toEqual({
			argv: ["swarm", "list", "--", "--as", "text"],
			handle: "alice/helper",
		});
	});

	test("rejects missing and repeated values", () => {
		expect(() => extractIdentityArg(["--as", "swarm", "--as=alice/helper"])).toThrow("at most once");
		expect(() => extractIdentityArg(["--as", "--pretty"])).toThrow("requires an agent handle");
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

test("identity command migration and selector conflicts fail before side effects", async () => {
	const { validateIdentityCommand, extractSessionArg } = await import("./args");

	for (const args of [
		["login", "--agent"],
		["whoami", "--agent"],
		["logout", "--agent"],
		["agent", "update", "--public"],
		["agent", "update", "--private"],
	])
		expect(() => validateIdentityCommand(args)).toThrow();
	expect(() => validateIdentityCommand(["agent", "create"], undefined, "old-attempt")).toThrow("--resume");
	expect(() => validateIdentityCommand(["chats", "list"], "alice/one", "session")).toThrow("not both");

	for (const command of [
		["login"],
		["whoami"],
		["logout"],
		["agent", "login"],
		["agent", "logout"],
		["agent", "list"],
	])
		expect(() => validateIdentityCommand(command, undefined, "session")).toThrow();

	for (const command of ["use", "unuse", "status"])
		expect(() => validateIdentityCommand(["agent", command], "alice/one")).toThrow();
	expect(extractSessionArg(["--session", "work", "chats", "send", "id", "--", "--session", "literal"])).toEqual({
		session: "work",
		argv: ["chats", "send", "id", "--", "--session", "literal"],
	});
	expect(() => extractSessionArg(["--session=x", "--session", "y"])).toThrow("at most once");
});
