import { describe, expect, test } from "bun:test";
import { delimiter, join } from "node:path";

const packageRoot = join(import.meta.dir, "..", "..");
const humanPath = (process.env.PATH ?? "")
	.split(delimiter)
	.filter((entry) => !entry.includes("/.pi/agent"))
	.join(delimiter);

/**
 * Detection is computed when gunshi/agent is imported, so it cannot be toggled
 * in-process — and the suite itself may run inside an agent harness that sets
 * AI_AGENT. Each case spawns the CLI with a fully controlled environment.
 * The command styles output with no auth, config, or network: the boolean
 * inline-value guard throws before any runtime is resolved.
 */
async function runStyledError(agentEnv: Record<string, string>) {
	const proc = Bun.spawn(["bun", "src/index.ts", "chats", "read", "x", "--checkpoint=false", "--pretty"], {
		cwd: packageRoot,
		env: { PATH: humanPath, HOME: process.env.HOME ?? "", ...agentEnv },
		stdout: "pipe",
		stderr: "pipe",
	});
	const stderr = await new Response(proc.stderr).text();
	expect(await proc.exited).toBe(1);
	return stderr;
}

describe("agent-aware output styling", () => {
	test("detected agents get plain text", async () => {
		const stderr = await runStyledError({ AI_AGENT: "claude" });
		expect(stderr).toContain("Error:");
		expect(stderr).not.toContain("\x1b[");
	});

	test("humans keep ANSI styling", async () => {
		const stderr = await runStyledError({});
		expect(stderr).toContain("Error:");
		expect(stderr).toContain("\x1b[31m");
	});
});
