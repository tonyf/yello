import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { localS3Environment, S3_APP_NAME, S3_BUCKET } from "dev-s3/config";
import { resolvePortlessUrl } from "../src/infra/portless";

const publicEndpoint = execFileSync("portless", ["get", S3_APP_NAME], { encoding: "utf8" }).trim();

async function waitForS3() {
	const deadline = Date.now() + 30_000;

	while (Date.now() < deadline) {
		const endpoint = resolvePortlessUrl(publicEndpoint);

		// Wait for Portless to register the sibling service, then use its loopback port.
		// This also avoids routing Bun's S3 requests through the development TLS proxy.
		if (endpoint !== publicEndpoint) {
			const response = await fetch(`${endpoint.replace(/\/$/, "")}/${S3_BUCKET}`, {
				method: "HEAD",
				signal: AbortSignal.timeout(1_000),
			}).catch(() => null);

			if (response?.ok) return endpoint;
		}

		await Bun.sleep(100);
	}

	throw new Error(`Local S3 is not ready at ${publicEndpoint}. Start all dev packages with portless.`);
}

const endpoint = await waitForS3();

// Configure Bun's default S3 client before the child runtime initializes it.
const server = Bun.spawn([process.execPath, "--hot", "src/server.ts", ...process.argv.slice(2)], {
	cwd: resolve(import.meta.dir, ".."),
	env: { ...process.env, ...localS3Environment(endpoint) },
	stdin: "inherit",
	stdout: "inherit",
	stderr: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => server.kill(signal));
}

process.exit(await server.exited);
