import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

async function unusedPort() {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;
	await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

	return port;
}

async function acceptsConnections(port: number) {
	return new Promise<boolean>((resolve) => {
		const socket = connect({ host: "127.0.0.1", port });

		const finish = (accepted: boolean) => {
			socket.destroy();
			resolve(accepted);
		};

		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
		socket.setTimeout(100, () => finish(false));
	});
}

it("exits the actual production server on a malformed signing key before opening its health listener", async () => {
	const directory = await mkdtemp(join(tmpdir(), "yello-startup-"));
	const serverDirectory = fileURLToPath(new URL("../..", import.meta.url));
	const dotenvPath = join(directory, "empty.env");
	await writeFile(dotenvPath, "");
	const port = await unusedPort();
	let dependencyPort = await unusedPort();

	while (dependencyPort === port) dependencyPort = await unusedPort();
	const origin = `http://127.0.0.1:${port}`;
	const syntheticMalformedKey = "'synthetic-startup-key-never-log-this";
	let accepted = false;
	const probes: Promise<void>[] = [];

	const probe = () => {
		probes.push(
			acceptsConnections(port).then((open) => {
				accepted ||= open;
			}),
		);
	};

	const timer = setInterval(probe, 20);

	try {
		const result = await new Promise<{ error: Error | null; stdout: string; stderr: string }>((resolve) => {
			execFile(
				"bun",
				["--no-env-file", "src/server.ts"],
				{
					cwd: serverDirectory,
					timeout: 10_000,
					killSignal: "SIGKILL",
					env: {
						// Allowlist only executable lookup; never inherit application credentials,
						// preload hooks, or repository dotenv settings from the test runner.
						PATH: process.env.PATH,
						TMPDIR: directory,
						DOTENV_CONFIG_PATH: dotenvPath,
						NODE_ENV: "production",
						PORT: String(port),
						DATABASE_URL: `postgresql://synthetic:synthetic@127.0.0.1:${dependencyPort}/yello_startup_test`,
						REDIS_URL: `redis://127.0.0.1:${dependencyPort}`,
						BETTER_AUTH_URL: origin,
						WEB_URL: origin,
						BETTER_AUTH_SECRET: "synthetic-startup-only-secret-32-characters",
						S2_BASIN: "startup-test",
						S2_BASIN_ENDPOINT: `http://127.0.0.1:${dependencyPort}`,
						S2_ACCESS_TOKEN: "synthetic",
						CHAT_MESSAGE_SIGNING_PRIVATE_JWK: syntheticMalformedKey,
						SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64url"),
						AUTUMN_SECRET_KEY: "synthetic",
						RESEND_API_KEY: "synthetic",
					},
				},
				(error, stdout, stderr) => resolve({ error, stdout, stderr }),
			);
		});

		clearInterval(timer);
		await Promise.all(probes);
		expect(result.error).toMatchObject({ code: 1, killed: false });
		expect(result.stderr).toContain("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be valid JSON");
		expect(result.stdout + result.stderr).not.toContain(syntheticMalformedKey);
		expect(result.stdout + result.stderr).not.toContain("server listening on");
		expect(accepted).toBe(false);
		expect(await acceptsConnections(port)).toBe(false);
	} finally {
		clearInterval(timer);
		await Promise.all(probes);
		await rm(directory, { recursive: true, force: true });
	}
}, 15_000);
