import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const packageRoot = join(import.meta.dir, "..", "..");

async function runUpdate(args: string[] = []) {
	const proc = Bun.spawn(["bun", "src/index.ts", "update", ...args], {
		cwd: packageRoot,
		env: { ...process.env, AI_AGENT: "codex" },
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);

	return { stdout, stderr, exitCode };
}

describe("update command", () => {
	test("rejects invalid exact versions", async () => {
		const result = await runUpdate(["--version", "next"]);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe("");
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "invalid_arguments",
			message: "--version must be an exact X.Y.Z version.",
		});
	});

	test("does not mutate source or npm-managed installations", async () => {
		const result = await runUpdate();
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "install_managed_externally",
			details: { distribution: "source" },
		});
	});
});
