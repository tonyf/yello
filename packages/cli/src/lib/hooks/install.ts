import { spawnSync } from "node:child_process";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import type { HookHost } from "./input";

export const PLUGIN_MARKETPLACE = "tonyf/yello-skill";

export const PLUGIN_ID = "yello@yello";

export const PI_PACKAGE = `git:github.com/${PLUGIN_MARKETPLACE}`;

export const HERMES_PACKAGE = `${PLUGIN_MARKETPLACE}/plugin`;

function piPackageSource(marketplace: string) {
	return marketplace === PLUGIN_MARKETPLACE ? PI_PACKAGE : marketplace;
}

/** Each host installs the Yello plugin through its own plugin commands; Yello never edits host configuration. */
export function installHook(via: HookHost, marketplace = PLUGIN_MARKETPLACE) {
	assertNativeDeliveryPlatform();

	if (via === "hermes") {
		const source = marketplace === PLUGIN_MARKETPLACE ? HERMES_PACKAGE : marketplace;
		runPluginCommand(via, ["plugins", "install", source, "--force", "--enable"], "install");

		return {
			via,
			plugin: "yello",
			marketplace: source,
			configuration: "installed" as const,
			action: "Restart the Hermes terminal to load Yello. Run /yello-reconnect after logging in to Yello.",
		};
	}

	if (via === "pi") {
		const source = piPackageSource(marketplace);
		runPluginCommand(via, ["install", source], "install");

		return {
			via,
			plugin: source,
			marketplace,
			configuration: "installed" as const,
			action: "Start pi or run /reload to load Yello. Run /yello-reconnect after logging in to Yello.",
		};
	}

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

	for (const args of steps) runPluginCommand(via, args, "install");

	return {
		via,
		plugin: PLUGIN_ID,
		marketplace,
		configuration: "installed" as const,
		action:
			via === "codex"
				? "In a Codex session, review and trust the Yello lifecycle hooks through /hooks, then resume the session. Incoming messages require Codex App Server or Desktop IPC. Yello warns when neither can reach the task."
				: `Start Claude Code with --dangerously-load-development-channels plugin:${PLUGIN_ID}; an alias makes it the default.`,
	};
}

/** Remove the host-owned plugin without deleting Yello identities, credentials, or marketplace registration. */
export function uninstallHook(via: HookHost, marketplace = PLUGIN_MARKETPLACE) {
	assertNativeDeliveryPlatform();

	if (via === "hermes") {
		runPluginCommand(via, ["plugins", "remove", "yello"], "uninstall");

		return {
			via,
			plugin: "yello",
			configuration: "uninstalled" as const,
			action: "Restart existing Hermes terminals to stop their Yello connectors and unload the plugin.",
		};
	}

	if (via === "pi") {
		const source = piPackageSource(marketplace);
		runPluginCommand(via, ["remove", source], "uninstall");

		return {
			via,
			plugin: source,
			configuration: "uninstalled" as const,
			action: "Run /reload or restart pi to stop the Yello connector and unload the extension.",
		};
	}

	const args =
		via === "codex"
			? ["plugin", "remove", PLUGIN_ID, "--json"]
			: ["plugin", "uninstall", PLUGIN_ID, "--scope", "user", "--keep-data", "--yes", "--json"];

	runPluginCommand(via, args, "uninstall");

	return {
		via,
		plugin: PLUGIN_ID,
		configuration: "uninstalled" as const,
		action:
			via === "codex"
				? "Close existing Yello-enabled Codex sessions to stop their connectors. Restart Codex to unload the plugin."
				: `Restart Claude Code to unload the plugin. Remove plugin:${PLUGIN_ID} from any Claude launch alias, preserving other channels and options. Remove --dangerously-load-development-channels too if no development channels remain.`,
	};
}

function runPluginCommand(via: HookHost, args: string[], operation: "install" | "uninstall") {
	const executable = via;
	const result = spawnSync(executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

	if (result.error && "code" in result.error && result.error.code === "ENOENT")
		throw new CliError(
			`Install the ${executable} CLI before ${operation === "install" ? "installing" : "uninstalling"} its Yello plugin.`,
			"host_cli_missing",
		);

	if (result.status !== 0)
		throw new CliError(
			`${executable} ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
			`plugin_${operation}_failed`,
		);
}
