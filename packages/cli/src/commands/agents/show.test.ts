import { describe, expect, test } from "bun:test";
import showCommand from "./show";

describe("agents show", () => {
	test("registers as a runnable command with a --json flag", () => {
		expect(showCommand.name).toBe("show");
		expect(showCommand.options?.json).toBeDefined();
		expect(typeof showCommand.handler).toBe("function");
	});
});
