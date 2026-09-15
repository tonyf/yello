import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { childEnvironment } from "../src/lib/paths";

const env = childEnvironment();

env.YELLO_CONFIG_DIR ??= resolve(import.meta.dir, "../../../.data/cli");

env.NODE_EXTRA_CA_CERTS ??= join(env.PORTLESS_STATE_DIR ?? join(homedir(), ".portless"), "ca.pem");

if (!env.YELLO_SERVER_URL?.trim()) {
	const portless = Bun.spawnSync(["portless", "get", "api.yello.dev"], { env, stderr: "inherit" });

	if (portless.exitCode !== 0) process.exit(portless.exitCode);
	env.YELLO_SERVER_URL = portless.stdout.toString().trim();

	if (!env.YELLO_SERVER_URL) throw new Error("Portless returned no development API URL.");
}

const child = Bun.spawn(
	[process.execPath, "--no-env-file", resolve(import.meta.dir, "../src/index.ts"), ...process.argv.slice(2)],
	{
		env,
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	},
);

process.exit(await child.exited);
