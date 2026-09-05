import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import init from "../../../s2-lite/init.json";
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

export async function startS2Lite(
	runId: string,
	temporaryRoot: string,
	existingPort?: number,
): Promise<S2LiteInstance> {
	const binary = findS2Binary();
	const port = existingPort ?? allocateLoopbackPort();
	const origin = `http://127.0.0.1:${port}`;
	const basin = `yello-cli-e2e-${runId}`;
	const dataRoot = join(temporaryRoot, "s2-lite");
	mkdirSync(dataRoot, { recursive: true });
	const spec = structuredClone(init);
	spec.basins[0].name = basin;
	const initPath = join(dataRoot, "init.json");
	writeFileSync(initPath, JSON.stringify(spec));
	const child = new ManagedProcess({
		name: "s2-lite",
		command: [binary, "lite", "--port", String(port), "--local-root", join(dataRoot, "db"), "--init-file", initPath],
		env: basicProcessEnvironment(),
	});
	try {
		await waitForHealth(origin, child, 20_000);
	} catch (error) {
		await child.stop().catch(() => {});
		throw error;
	}
	return { origin, basin, process: child };
}
