import { generateKeyPairSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { ChatSigningPublicJwk } from "./chat-verification";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { allocateLoopbackPort } from "./ports";

export type ServerInstance = {
	origin: string;
	betterAuthSecret: string;
	chatSigningPublicJwk: ChatSigningPublicJwk;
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
	const signingKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const kid = "cli-e2e-configured-signing-key";
	const chatSigningPublicJwk = { ...signingKeys.publicKey.export({ format: "jwk" }), kid };
	const chatSigningPrivateJwk = { ...signingKeys.privateKey.export({ format: "jwk" }), kid };
	const child = new ManagedProcess({
		name: "Yello server",
		command: [process.execPath, "--no-env-file", "run", "src/server.ts"],
		cwd: join(input.repositoryRoot, "packages", "server"),
		env: {
			...basicProcessEnvironment(),
			NODE_ENV: "e2e",
			// Bun also autoloads repository .env files before dotenv/config runs.
			// The golden harness must never contact a developer's billing account.
			AUTUMN_SECRET_KEY: "",
			PORT: String(port),
			DATABASE_URL: input.databaseUrl,
			// The fallback server is PGlite; CI supplies a real PostgreSQL URL.
			YELLO_PGLITE: process.env.YELLO_E2E_DATABASE_URL ? "" : "1",
			REDIS_URL: input.redisUrl,
			BETTER_AUTH_URL: origin,
			WEB_URL: origin,
			BETTER_AUTH_SECRET: betterAuthSecret,
			S2_BASIN: input.s2Basin,
			S2_BASIN_ENDPOINT: input.s2Origin,
			S2_ACCESS_TOKEN: "ignored",
			// Exercise the configured production signing path with a verifiable fixture key.
			CHAT_MESSAGE_SIGNING_PRIVATE_JWK: JSON.stringify(chatSigningPrivateJwk),
			SECRETS_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
			DOTENV_CONFIG_PATH: input.dotenvPath,
		},
	});
	await waitForServer(origin, child, 30_000);
	return { origin, betterAuthSecret, chatSigningPublicJwk, process: child };
}
