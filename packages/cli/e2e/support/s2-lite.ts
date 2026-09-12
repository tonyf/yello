import { existsSync } from "node:fs";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { allocateLoopbackPort } from "./ports";

export type S2LiteInstance = {
	origin: string;
	basin: string;
	process: ManagedProcess;
};

function findS2Binary(): string {
	const configured = process.env.YELLO_E2E_S2_BIN;

	if (configured) {
		const found = Bun.which(configured);

		if (found) return found;

		if (existsSync(configured)) return configured;
		throw new Error(`YELLO_E2E_S2_BIN does not exist or is not executable: ${configured}`);
	}

	const found = Bun.which("s2");

	if (found) return found;
	throw new Error(
		[
			"s2 is required for the CLI live-server E2E suite.",
			"Install it with `brew install s2-streamstore/s2/s2`, `cargo install --locked s2-cli`,",
			"or a pinned release binary from https://github.com/s2-streamstore/s2/releases.",
			"You may also set YELLO_E2E_S2_BIN to the executable path.",
		].join(" "),
	);
}

async function waitForHealth(origin: string, child: ManagedProcess, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown;

	while (Date.now() < deadline) {
		if (!child.running) throw child.failure("exited before /health became ready");

		try {
			const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1_000) });

			if (response.ok) return;
			lastError = new Error(`HTTP ${response.status}`);
		} catch (error) {
			lastError = error;
		}

		await Bun.sleep(100);
	}

	throw child.failure(`did not become healthy within ${timeoutMs}ms${lastError ? `: ${String(lastError)}` : ""}`);
}

export async function startS2Lite(runId: string): Promise<S2LiteInstance> {
	const binary = findS2Binary();
	const port = allocateLoopbackPort();
	const origin = `http://127.0.0.1:${port}`;

	const child = new ManagedProcess({
		name: "s2-lite",
		command: [binary, "lite", "--port", String(port)],
		env: basicProcessEnvironment(),
	});

	await waitForHealth(origin, child, 20_000);

	const basin = `yello-cli-e2e-${runId}`;

	const create = new ManagedProcess({
		name: "S2 basin creation",
		// Match production: the chat route must initialize a never-written stream.
		command: [binary, "create-basin", basin, "--create-stream-on-append"],
		env: {
			...basicProcessEnvironment(),
			S2_ACCOUNT_ENDPOINT: origin,
			S2_BASIN_ENDPOINT: origin,
			S2_ACCESS_TOKEN: "ignored",
		},
		capture: "complete",
	});

	const result = await create.waitForExit(20_000);

	if (result.exitCode !== 0) {
		await child.stop().catch(() => {});
		throw create.failure(`failed with exit code ${result.exitCode}`);
	}

	return { origin, basin, process: child };
}
