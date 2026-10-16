import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";

const result = z.object({
	statuses: z.array(z.number()),
	envelopes: z.number(),
	exceptionTypes: z.array(z.string()),
	stackFrames: z.number(),
	diagnosticSpan: z.boolean(),
	sqlState: z.boolean(),
	logLeaked: z.array(z.string()),
	leaked: z.array(z.string()),
});

function capture(unsafe = false, fatal = false) {
	const output = spawnSync(
		"bun",
		[
			fileURLToPath(new URL("./sentry.fixture.ts", import.meta.url)),
			...(unsafe ? ["--unsafe"] : []),
			...(fatal ? ["--fatal"] : []),
		],
		{ encoding: "utf8", timeout: 15_000 },
	);

	expect(output.error).toBeUndefined();
	expect(output.status).toBe(fatal ? 1 : 0);
	expect(output.stderr).not.toContain("SYNTHETIC_");

	return result.parse(JSON.parse(output.stdout.trim().split("\n").at(-1) ?? ""));
}

it("retains real Bun/Hono errors while excluding MCP content and OAuth credentials from Sentry", () => {
	const baseline = capture(true);
	expect(baseline.leaked.length).toBeGreaterThan(0);
	const safe = capture();
	expect(safe.statuses).toEqual([500, 500, 500, 500]);
	expect(safe.envelopes).toBeGreaterThan(0);
	expect(safe.exceptionTypes).toContain("SyntaxError");
	expect(safe.exceptionTypes.length).toBeGreaterThanOrEqual(3);
	expect(safe.stackFrames).toBeGreaterThan(0);
	expect(safe.diagnosticSpan).toBe(true);
	expect(safe.sqlState).toBe(true);
	expect(safe.logLeaked).toEqual([]);
	expect(safe.leaked).toEqual([]);
}, 30_000);

it("captures first and repeated fatal exceptions without printing their content and exits nonzero", () => {
	const fatal = capture(false, true);
	expect(fatal.exceptionTypes).toHaveLength(2);
	expect(fatal.stackFrames).toBeGreaterThan(0);
	expect(fatal.logLeaked).toEqual([]);
	expect(fatal.leaked).toEqual([]);
}, 15_000);
