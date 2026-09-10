import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { assertNativeDeliveryPlatform, currentCliCommand } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import type { HookHost } from "./input";
import { assertNoPluginHook } from "./plugin-hooks";

type Config = Record<string, unknown>;
type Handler = { type?: string; command?: string; statusMessage?: string; [key: string]: unknown };
type Group = { hooks: Handler[]; [key: string]: unknown };
const OWNER = "Yello session startup";
function object(value: unknown): value is Config {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function readConfig(path: string): { text: string | null; value: Config } {
	if (!existsSync(path)) return { text: null, value: {} };
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.isSymbolicLink())
		throw new CliError(`Configuration is not a regular file: ${path}`, "invalid_hook_configuration");
	const text = readFileSync(path, "utf8");
	try {
		const value = path.endsWith(".toml") ? Bun.TOML.parse(text) : JSON.parse(text);
		if (!object(value)) throw new Error("not an object");
		return { text, value };
	} catch {
		throw new CliError(`Malformed host configuration: ${path}`, "invalid_hook_configuration");
	}
}
function startGroups(config: Config): Group[] {
	if (config.hooks === undefined) return [];
	if (!object(config.hooks))
		throw new CliError("The host hooks configuration must be an object.", "invalid_hook_configuration");
	const groups = config.hooks.SessionStart ?? [];
	if (
		!Array.isArray(groups) ||
		groups.some(
			(group) =>
				!object(group) || !Array.isArray(group.hooks) || group.hooks.some((handler: unknown) => !object(handler)),
		)
	)
		throw new CliError("Invalid SessionStart handlers.", "invalid_hook_configuration");
	return groups as Group[];
}
function isYello(handler: Handler) {
	return handler.statusMessage === OWNER || /\bhooks\s+session-start\b/.test(handler.command ?? "");
}
export function mergeHook(config: Config, command: string) {
	const groups = startGroups(config);
	const entries = groups.flatMap((group) => group.hooks).filter(isYello);
	if (entries.some((entry) => entry.statusMessage !== OWNER))
		throw new CliError(
			"An unowned Yello startup hook already exists. Review it before installing.",
			"duplicate_yello_hook",
		);
	const handler = { type: "command", command, timeout: 60, statusMessage: OWNER };
	const retained = groups
		.map((group) => ({ ...group, hooks: group.hooks.filter((entry) => !isYello(entry)) }))
		.filter((group) => group.hooks.length);
	return {
		...config,
		hooks: { ...(object(config.hooks) ? config.hooks : {}), SessionStart: [...retained, { hooks: [handler] }] },
	};
}
export function writeHookConfig(path: string, original: string | null, next: string, beforeCommit?: () => void) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const lock = `${path}.yello.lock`;
	try {
		writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
	} catch {
		throw new CliError(`Hook configuration is being edited: ${path}`, "hook_configuration_changed");
	}
	const temporary = `${path}.${crypto.randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, next, { mode: existsSync(path) ? lstatSync(path).mode & 0o777 : 0o600 });
		beforeCommit?.();
		if (existsSync(path) && !lstatSync(path).isFile())
			throw new CliError(`Hook configuration changed during installation: ${path}`, "hook_configuration_changed");
		if ((existsSync(path) ? readFileSync(path, "utf8") : null) !== original)
			throw new CliError(`Hook configuration changed during installation: ${path}`, "hook_configuration_changed");
		renameSync(temporary, path);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
		unlinkSync(lock);
	}
}
function projectRoot() {
	try {
		return execFileSync("git", ["rev-parse", "--show-toplevel"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return undefined;
	}
}
function hostPaths(via: HookHost, root: string | undefined) {
	const home =
		via === "codex"
			? (process.env.CODEX_HOME ?? join(homedir(), ".codex"))
			: (process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"));
	if (via === "codex")
		return {
			home,
			user: [join(home, "hooks.json"), join(home, "config.toml")],
			project: root ? [join(root, ".codex", "hooks.json"), join(root, ".codex", "config.toml")] : [],
		};
	return {
		home,
		user: [join(home, "settings.json")],
		project: root ? [join(root, ".claude", "settings.local.json"), join(root, ".claude", "settings.json")] : [],
	};
}
export function installHook(via: HookHost, scope: "user" | "project") {
	assertNativeDeliveryPlatform();
	const root = projectRoot();
	if (scope === "project" && !root)
		throw new CliError("Project hook installation requires a Git repository.", "project_required");
	const paths = hostPaths(via, root);
	return withInstallationLock(paths.home, () => installTarget(via, paths, root, scope));
}
function installTarget(
	via: HookHost,
	paths: ReturnType<typeof hostPaths>,
	root: string | undefined,
	scope: "user" | "project",
) {
	const layer = paths[scope];
	const target = targetConfiguration(via, layer);
	if (!target) throw new CliError("Missing host configuration path.", "invalid_hook_configuration");
	for (const path of [...paths.user, ...paths.project]) {
		if (path !== target && startGroups(readConfig(path).value).some((group) => group.hooks.some(isYello)))
			throw new CliError(`A Yello startup hook already exists in ${path}.`, "duplicate_yello_hook");
	}
	const settings = mergedHostSettings([
		...paths.user,
		...(via === "claude" ? [...paths.project].reverse() : paths.project),
	]);
	assertNoPluginHook(via, paths.home, root, settings, readConfig, (config) =>
		startGroups(config).some((group) => group.hooks.some(isYello)),
	);
	const disabled = hooksDisabled(via, settings);
	const original = readConfig(target);
	const merged = mergeHook(original.value, `${currentCliCommand()} hooks session-start --via ${via}`);
	const changed = JSON.stringify(original.value) !== JSON.stringify(merged);
	const serialized = target.endsWith(".toml") ? Bun.TOML.stringify(merged) : `${JSON.stringify(merged, null, 2)}\n`;
	if (serialized === undefined)
		throw new CliError("Unable to serialize hook configuration.", "invalid_hook_configuration");
	if (changed) writeHookConfig(target, original.text, serialized);
	return {
		via,
		path: target,
		configuration: changed ? "installed" : "unchanged",
		activation: disabled ? "blocked" : "required",
		disabledByConfiguration: disabled,
		action:
			via === "codex"
				? "Review and trust this hook through /hooks, and configure the native socket for each thread."
				: "Start a new session to load the hook, and configure the host-owned Yello MCP channel. Host policy may disable hooks.",
	};
}

function mergedHostSettings(paths: string[]) {
	const settings: Config = {};
	for (const path of paths) {
		const config = readConfig(path).value;
		for (const key of ["plugins", "enabledPlugins", "features"]) {
			const value = config[key];
			if (object(value)) settings[key] = { ...(object(settings[key]) ? settings[key] : {}), ...value };
		}
		for (const key of ["disableAllHooks", "allowManagedHooksOnly", "allow_managed_hooks_only"]) {
			if (config[key] !== undefined) settings[key] = config[key];
		}
	}
	return settings;
}
function hooksDisabled(via: HookHost, settings: Config) {
	if (via === "claude") return settings.disableAllHooks === true || settings.allowManagedHooksOnly === true;
	const features = object(settings.features) ? settings.features : {};
	return (features.hooks ?? features.codex_hooks) === false || settings.allow_managed_hooks_only === true;
}

function targetConfiguration(via: HookHost, layer: string[]) {
	const inline = via === "codex" ? layer[1] : undefined;
	return inline && readConfig(inline).value.hooks !== undefined ? inline : layer[0];
}

function withInstallationLock<T>(home: string, install: () => T): T {
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const lock = join(home, ".yello-hooks-install.lock");
	try {
		writeFileSync(lock, "", { mode: 0o600, flag: "wx" });
	} catch {
		throw new CliError(
			"Another Yello hook installation is in progress. Retry after it finishes.",
			"hook_configuration_changed",
		);
	}
	try {
		return install();
	} finally {
		unlinkSync(lock);
	}
}
