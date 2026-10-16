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

export type HostedServerFixture = {
	authOrigin: string;
	webOrigin: string;
	resource: string;
	localGatewayKey: string;
	gatewayUrl?: string;
	chatAgents?: boolean;
	certificatePath: string;
	callbackPort: number;
	callbackCertificatePath: string;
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
	betterAuthSecret?: string;
	hosted?: HostedServerFixture;
}): Promise<ServerInstance> {
	const port = allocateLoopbackPort();
	const origin = `http://127.0.0.1:${port}`;
	const betterAuthSecret = input.betterAuthSecret ?? randomBytes(32).toString("base64url");
	const signingKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const kid = "cli-e2e-configured-signing-key";
	const chatSigningPublicJwk = { ...signingKeys.publicKey.export({ format: "jwk" }), kid };
	const chatSigningPrivateJwk = { ...signingKeys.privateKey.export({ format: "jwk" }), kid };

	const child = new ManagedProcess({
		name: "Yello server",
		command: [
			process.execPath,
			"--no-env-file",
			"run",
			...(input.hosted
				? ["--preload", join(input.repositoryRoot, "packages/cli/e2e/support/hosted-webhook.preload.ts")]
				: []),
			"src/server.ts",
		],
		cwd: join(input.repositoryRoot, "packages", "server"),
		env: {
			...basicProcessEnvironment(),
			NODE_ENV: "e2e",
			// Bun also autoloads repository .env files before dotenv/config runs.
			// The golden harness must never contact a developer's billing account.
			AUTUMN_SECRET_KEY: "",
			PORT: String(port),
			DATABASE_URL: input.databaseUrl,
			REDIS_URL: input.redisUrl,
			BETTER_AUTH_URL: input.hosted?.authOrigin ?? origin,
			WEB_URL: input.hosted?.webOrigin ?? origin,
			...(input.hosted
				? {
						YELLO_MCP_RESOURCE_URL: input.hosted.resource,
						YELLO_MCP_GATEWAY_URL: input.hosted.gatewayUrl,
						YELLO_MCP_CHAT_AGENTS: input.hosted.chatAgents ? "1" : undefined,
						YELLO_MCP_LOCAL_GATEWAY_KEY: input.hosted.localGatewayKey,
						YELLO_MCP_WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
						NODE_EXTRA_CA_CERTS: input.hosted.certificatePath,
						YELLO_E2E_HOSTED_CALLBACK_PORT: String(input.hosted.callbackPort),
						YELLO_E2E_HOSTED_CALLBACK_CA: input.hosted.callbackCertificatePath,
					}
				: {}),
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

	try {
		await waitForServer(origin, child, 30_000);
	} catch (error) {
		// Callers can register this process only after readiness succeeds.
		try {
			await child.stop();
		} catch (cleanupError) {
			throw new AggregateError([error, cleanupError], "Server startup and cleanup failed");
		}

		throw error;
	}

	return { origin, betterAuthSecret, chatSigningPublicJwk, process: child };
}
