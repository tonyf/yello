import { spawnSync } from "node:child_process";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import type { HookHost } from "./input";

export const PLUGIN_MARKETPLACE = "tonyf/yello-skill";

export const PLUGIN_ID = "yello@yello";

/** Each host installs the Yello plugin through its own plugin commands; Yello never edits host configuration. */
export function installHook(via: HookHost, marketplace = PLUGIN_MARKETPLACE) {
	assertNativeDeliveryPlatform();
	const executable = via === "codex" ? "codex" : "claude";

	const steps: string[][] =
		via === "codex"
			? [
					["plugin", "marketplace", "add", marketplace, "--json"],
					["plugin", "add", PLUGIN_ID, "--json"],
				]
			: [
					["plugin", "marketplace", "add", marketplace],
					["plugin", "install", PLUGIN_ID, "--scope", "user", "--yes", "--json"],
				];

	for (const args of steps) {
		const result = spawnSync(executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

		if (result.error && "code" in result.error && result.error.code === "ENOENT")
			throw new CliError(`Install the ${executable} CLI before installing its Yello plugin.`, "host_cli_missing");

		if (result.status !== 0)
			throw new CliError(
				`${executable} ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
				"plugin_install_failed",
			);
	}

	return {
		via,
		plugin: PLUGIN_ID,
		marketplace,
		configuration: "installed" as const,
		action:
			via === "codex"
				? "With the official standalone Codex installation, run codex remote-control start to enable remote control and start the background server, then codex --remote unix://. Trust the Yello hook through /hooks and resume. For manual setup without remote control, use codex app-server daemon start instead. Without the managed package, keep codex app-server --listen unix:// running in a separate terminal."
				: `Start Claude Code with --dangerously-load-development-channels plugin:${PLUGIN_ID}; an alias makes it the default.`,
	};
}
