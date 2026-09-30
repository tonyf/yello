import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { privacyTarget } from "../../src/lib/privacy/platform";
import { CLI_VERSION } from "../../src/lib/version";
import { CliStreamingProcess } from "./cli";
import type { CliE2EHarness } from "./harness";
import { ManagedProcess } from "./managed-process";
import type { RunOptions } from "./types";

/** Real plugin bootstrap against a local artifact origin, with no global CLI or saved owner login. */
export async function installPluginRuntime(harness: CliE2EHarness) {
	const root = join(harness.temporaryRoot, "plugin-install");
	const plugin = join(root, "plugin");
	const archive = join(root, "runtime.tar.gz");
	const artifact = `yello-v${CLI_VERSION}-${privacyTarget()}.tar.gz`;
	cpSync(resolve(import.meta.dir, "../../skill"), plugin, { recursive: true });
	mkdirSync(join(plugin, "runtime"), { recursive: true });
	const pack = Bun.spawnSync(["tar", "-czf", archive, "-C", resolve(harness.executable, ".."), "yello"]);

	if (pack.exitCode !== 0) throw new Error(pack.stderr.toString());
	const digest = new Bun.CryptoHasher("sha256").update(await Bun.file(archive).arrayBuffer()).digest("hex");
	writeFileSync(join(plugin, "runtime/SHA256SUMS"), `${digest}  ${artifact}\n`);
	let downloads = 0;

	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			if (new URL(request.url).pathname !== `/releases/${CLI_VERSION}/${artifact}`)
				return new Response(null, { status: 404 });
			downloads++;

			return new Response(Bun.file(archive));
		},
	});

	const launcher = join(plugin, "scripts/yello");

	const environment = {
		PATH: "/usr/bin:/bin",
		HOME: root,
		YELLO_PLUGIN_CACHE: join(root, "cache"),
		YELLO_DOWNLOAD_BASE_URL: `http://127.0.0.1:${server.port}`,
		YELLO_CONFIG_DIR: harness.alice.configDirectory,
		YELLO_SERVER_URL: harness.serverOrigin,
		YELLO_SENTRY_DSN: "",
		AI_AGENT: "plugin-install-e2e",
	};

	const children = new Set<CliStreamingProcess>();

	const spawn = (args: string[], options: RunOptions = {}) => {
		const child = new CliStreamingProcess(
			new ManagedProcess({
				name: `plugin ${args[0]}`,
				command: ["/bin/sh", launcher, ...args],
				env: { ...environment, ...options.env },
				input: options.input,
			}),
			(finished) => {
				if (!finished.managed.running) children.delete(finished);
			},
		);

		children.add(child);

		return child;
	};

	return {
		launcher,
		environment,
		spawn,
		async run(args: string[], options: RunOptions = {}) {
			const child = spawn(args, options);

			try {
				return await child.waitForExit(options.timeoutMs);
			} catch (error) {
				await child.kill("SIGKILL").catch(() => {});
				throw error;
			}
		},
		downloads: () => downloads,
		async close() {
			await Promise.all([...children].map((child) => child.kill().catch(() => {})));
			server.stop(true);
		},
	};
}
