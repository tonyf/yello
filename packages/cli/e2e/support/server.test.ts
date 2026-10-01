import { expect, test } from "bun:test";
import { join } from "node:path";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";

async function startupFailure(cleanupFails: boolean) {
	// Bun module mocks change live bindings; isolate them from actual E2E startup.
	const source = `
import { mock } from "bun:test";
let child;
class ProcessFixture {
 running = true;
 stops = 0;
 constructor() { child = this; }
 async stop() {
  await Bun.sleep(1);
  this.stops++;
  this.running = false;
  if (${cleanupFails}) throw new Error("fixture cleanup failed");
 }
 failure(message) { return new Error(message); }
}
mock.module(${JSON.stringify(join(import.meta.dir, "managed-process.ts"))}, () => ({
 ManagedProcess: ProcessFixture, basicProcessEnvironment: () => ({})
}));
mock.module(${JSON.stringify(join(import.meta.dir, "ports.ts"))}, () => ({ allocateLoopbackPort: () => 49152 }));
const { startServer } = await import(${JSON.stringify(join(import.meta.dir, "server.ts"))});
let clockReads = 0;
Date.now = () => clockReads++ === 0 ? 0 : 40000;
try {
 await startServer({ repositoryRoot: "/synthetic", databaseUrl: "postgresql://localhost/yello_cli_e2e_fixture",
  redisUrl: "redis://localhost", s2Origin: "http://localhost", s2Basin: "fixture", dotenvPath: "/synthetic/empty.env" });
 throw new Error("unexpected readiness");
} catch (error) {
 console.log(JSON.stringify({ stops: child.stops, running: child.running, message: error.message,
  errors: error instanceof AggregateError ? error.errors.map(value => value.message) : [] }));
}`;

	const probe = new ManagedProcess({
		name: "server startup cleanup probe",
		command: [process.execPath, "--no-env-file", "--eval", source],
		env: basicProcessEnvironment(),
		capture: "complete",
	});

	try {
		const result = await probe.waitForExit(5_000);
		expect(result.exitCode, result.stderr).toBe(0);

		return JSON.parse(result.stdout) as { stops: number; running: boolean; message: string; errors: string[] };
	} finally {
		await probe.stop();
	}
}

test("server startup waits for child cleanup before reporting a readiness timeout", async () => {
	const result = await startupFailure(false);
	expect(result.stops).toBe(1);
	expect(result.running).toBe(false);
	expect(result.message).toContain("did not become ready within 30000ms");
});

test("server startup retains readiness diagnostics when child cleanup also fails", async () => {
	const result = await startupFailure(true);
	expect(result.stops).toBe(1);
	expect(result.errors).toEqual([
		expect.stringContaining("did not become ready within 30000ms"),
		"fixture cleanup failed",
	]);
});
