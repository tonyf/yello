import { describe, expect, test } from "bun:test";
import { ArgsValidationError, ArgsValidationErrorKeys, CommandNotFoundError } from "gunshi";
import { describeCliError, suggestName } from "@/lib/cli-errors";

describe("suggestName", () => {
	test("offers the closest candidate within the distance cap", () => {
		expect(suggestName("chast", ["chats", "connections", "orgs"])).toBe("chats");
	});

	test("offers nothing when every candidate is far away", () => {
		expect(suggestName("zzz", ["chats", "connections", "orgs"])).toBeUndefined();
	});

	test("offers nothing with no candidates", () => {
		expect(suggestName("chast", [])).toBeUndefined();
	});

	test("counts an adjacent transposition as one edit", () => {
		expect(suggestName("teems", ["teams", "members", "invite"])).toBe("teams");
	});
});

describe("describeCliError", () => {
	test("suggests a command for a close CommandNotFoundError typo", () => {
		const error = new CommandNotFoundError("Command not found: chast", {
			commandName: "chast",
			candidates: ["agents", "chats", "connections", "orgs"],
		});

		expect(describeCliError(error)).toEqual(["Command not found: chast. Did you mean chats?"]);
	});

	test("leaves a distant command name unsuggested", () => {
		const error = new CommandNotFoundError("Command not found: frobnicate", {
			commandName: "frobnicate",
			candidates: ["agents", "chats", "connections", "orgs"],
		});

		expect(describeCliError(error)).toEqual(["Command not found: frobnicate"]);
	});

	test("still suggests flags for unknown options inside an AggregateError", () => {
		const error = new AggregateError([
			new ArgsValidationError("Unknown option: --jsn", {
				code: ArgsValidationErrorKeys.unknownOption,
				values: { rawName: "--jsn", candidates: ["--json", "--help"] },
			}),
		]);

		expect(describeCliError(error)).toEqual(["Unknown option: --jsn. Did you mean --json?"]);
	});

	test("passes through non-gunshi errors unchanged", () => {
		expect(describeCliError(new Error("boom"))).toEqual(["boom"]);
	});
});
