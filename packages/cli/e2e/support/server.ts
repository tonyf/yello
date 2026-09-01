import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { allocateLoopbackPort } from "./ports";

export type ServerInstance = {
	origin: string;
	betterAuthSecret: string;
	process: ManagedProcess;
};

async function waitForServer(origin: string, child: ManagedProcess, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown;
	while (Date.now() < deadline) {
		if (!child.running) throw child.failure("exited before /api/ready became ready");
		try {
			const response = await fetch(`${origin}/api/ready`, { signal: AbortSignal.timeout(2_000) });
			const body = (await response.json()) as { ready?: boolean };
			if (response.ok && body.ready === true) return;
			lastError = new Error(`HTTP ${response.status}: ${JSON.stringify(body)}`);
		} catch (error) {
			lastError = error;
		}
		await Bun.sleep(100);
	}
	throw child.failure(`did not become ready within ${timeoutMs}ms${lastError ? `: ${String(lastError)}` : ""}`);
}

export async function startServer(input: {
	repositoryRoot: string;
	databaseUrl: string;
	redisUrl: string;
	s2Origin: string;
	s2Basin: string;
	dotenvPath: string;
}): Promise<ServerInstance> {
	const port = allocateLoopbackPort();
	const origin = `http://127.0.0.1:${port}`;
	const betterAuthSecret = randomBytes(32).toString("base64url");
	const child = new ManagedProcess({
		name: "Yello server",
		command: [process.execPath, "run", "src/server.ts"],
		cwd: join(input.repositoryRoot, "packages", "server"),
		env: {
			...basicProcessEnvironment(),
			NODE_ENV: "e2e",
			PORT: String(port),
			DATABASE_URL: input.databaseUrl,
			REDIS_URL: input.redisUrl,
			BETTER_AUTH_URL: origin,
			WEB_URL: origin,
			BETTER_AUTH_SECRET: betterAuthSecret,
			S2_BASIN: input.s2Basin,
			S2_BASIN_ENDPOINT: input.s2Origin,
			S2_ACCESS_TOKEN: "ignored",
			YELLO_E2E_LOCAL_S2: "1",
			SECRETS_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
			DOTENV_CONFIG_PATH: input.dotenvPath,
		},
	});
	await waitForServer(origin, child, 30_000);
	return { origin, betterAuthSecret, process: child };
}
