import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { type HostConfig, isHostConfig as object } from "./config";
import type { HookHost } from "./input";

type Config = HostConfig;

type ReadConfig = (path: string) => { value: Config };

function directories(path: string) {
	if (!existsSync(path)) return [];

	return readdirSync(path, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name);
}

function codexRoots(home: string, settings: Config) {
	const cache = join(home, "plugins", "cache");
	const disabled = object(settings.plugins) ? settings.plugins : {};

	return directories(cache).flatMap((marketplace) =>
		directories(join(cache, marketplace)).flatMap((name) => {
			const setting = disabled[`${name}@${marketplace}`];

			if (object(setting) && setting.enabled === false) return [];

			return directories(join(cache, marketplace, name)).map((version) => join(cache, marketplace, name, version));
		}),
	);
}

function claudeRoots(home: string, settings: Config, root: string | undefined, read: ReadConfig) {
	const enabled = object(settings.enabledPlugins) ? settings.enabledPlugins : {};
	const installed = read(join(home, "plugins", "installed_plugins.json")).value.plugins;

	if (!object(installed)) return [];

	return Object.entries(installed).flatMap(([name, entries]) => {
		if (enabled[name] !== true || !Array.isArray(entries)) return [];

		return entries.flatMap((entry) => {
			if (!object(entry) || !(entry.scope === "user" || entry.scope === "managed" || entry.projectPath === root))
				return [];
			const path = z.string().safeParse(entry.installPath).data;

			return path === undefined ? [] : [path];
		});
	});
}

function hookSources(root: string, via: HookHost, read: ReadConfig): Config[] {
	const manifest = read(join(root, via === "codex" ? ".codex-plugin" : ".claude-plugin", "plugin.json")).value;
	const hooks = manifest.hooks ?? "./hooks/hooks.json";
	const sources = Array.isArray(hooks) ? hooks : [hooks];

	return sources.map((source) => {
		if (object(source)) return source;

		const hookPath = z.string().safeParse(source).data;

		if (!hookPath?.startsWith("./")) throw new CliError("Invalid plugin hook path.", "invalid_hook_configuration");
		const path = resolve(root, hookPath);

		if (relative(root, path).startsWith(".."))
			throw new CliError("Plugin hook path leaves its root.", "invalid_hook_configuration");

		return read(path).value;
	});
}

/** Cached Codex plugin versions can coexist; report a possible duplicate instead of selecting one by mtime. */
export function assertNoPluginHook(
	via: HookHost,
	home: string,
	root: string | undefined,
	settings: Config,
	read: ReadConfig,
	containsYello: (config: Config) => boolean,
) {
	const roots = via === "codex" ? codexRoots(home, settings) : claudeRoots(home, settings, root, read);

	for (const plugin of roots) {
		if (hookSources(plugin, via, read).some(containsYello))
			throw new CliError(
				`A Yello startup hook is present in plugin ${plugin}. Review its activation before adding another hook.`,
				"duplicate_yello_hook",
			);
	}
}
