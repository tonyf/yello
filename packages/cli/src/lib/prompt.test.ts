import { afterEach, describe, expect, test } from "bun:test";
import { confirm } from "./prompt";

const originalStdin = process.stdin.isTTY;
const originalStdout = process.stdout.isTTY;

afterEach(() => {
	process.stdin.isTTY = originalStdin;
	process.stdout.isTTY = originalStdout;
});

describe("confirm", () => {
	// A daemonized or piped session has nobody to answer. Blocking on the question
	// there would hang the caller forever, so the fallback decides instead.
	test("returns the caller's fallback without reading stdin when either end is not a TTY", async () => {
		process.stdin.isTTY = false;
		process.stdout.isTTY = true;
		expect(await confirm("Remove member?", { default: false, fallback: true })).toBe(true);

		process.stdin.isTTY = true;
		process.stdout.isTTY = false;
		expect(await confirm("Remove member?", { default: true, fallback: false })).toBe(false);
	});
});
