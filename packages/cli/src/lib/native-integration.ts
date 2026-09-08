import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { MAX_NATIVE_SYMLINK_HOPS, NATIVE_HOOK_TIMEOUT_SECONDS } from "./delivery/constants";
import { configDirectory } from "./delivery/database";
import { HookConfiguration, HookLocations } from "./delivery/schemas";
import { cliInvocation, shellQuote } from "./delivery/setup";
import { hooksStatus } from "./delivery/status";
import { CliError } from "./json-output";
import type { Harness } from "./session-types";

export function installHooks(harness: Harness, config?: string) {
	const requested =
		config ??
		(harness === "codex"
			? join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "hooks.json")
			: join(homedir(), ".claude", "settings.json"));
	const configPath = isAbsolute(requested) ? requested : `${process.cwd()}/${requested}`;
	const file = new NativeConfiguration(configPath);
	let value: unknown;
	try {
		value = JSON.parse(file.original ?? "{}");
	} catch {
		throw new CliError("Hook configuration is not valid JSON.", "native_config_invalid");
	}
	const parsed = HookConfiguration.safeParse(value);
	if (!parsed.success) throw new CliError("Hook configuration has an invalid structure.", "native_config_invalid");
	const document = parsed.data;
	const hooks = document.hooks ?? {};
	const suffix = ` # yello-native:${harness}`;
	for (const [event, groups] of Object.entries(hooks)) {
		hooks[event] = groups
			.map((group) => ({ ...group, hooks: group.hooks.filter((handler) => !handler.command?.endsWith(suffix)) }))
			.filter((group) => group.hooks.length > 0);
	}
	const events =
		harness === "codex"
			? ["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "Stop"]
			: ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"];
	const command = `exec ${[...cliInvocation(), "hook", "run", "--harness", harness].map(shellQuote).join(" ")}${suffix}`;
	for (const event of events) {
		hooks[event] ??= [];
		hooks[event].push({ hooks: [{ type: "command", command, timeout: NATIVE_HOOK_TIMEOUT_SECONDS }] });
	}
	document.hooks = hooks;
	file.commit(document);
	{
		const path = join(configDirectory(), "delivery", "hooks.json");
		const registration = new NativeConfiguration(path);
		const locations = HookLocations.parse(JSON.parse(registration.original ?? "{}"));
		locations[harness] = { configPath };
		registration.commit(locations);
	}
	return {
		harness,
		configPath,
		events,
		instruction:
			harness === "codex"
				? "Review and trust these hooks in Codex `/hooks`; hooks run only after trust."
				: "Restart or resume Claude to load the hooks.",
	};
}

export function hooksInstalled(harness: Harness) {
	return hooksStatus(harness).installed;
}

/** Both the harness file and the location registry use the same optimistic atomic write. */
export class NativeConfiguration {
	readonly path: string;
	readonly original: string | null;
	constructor(path: string) {
		let target = isAbsolute(path) ? "/" : process.cwd();
		const remaining = path.split("/");
		let hops = 0;
		while (remaining.length) {
			const component = remaining.shift();
			// Dot components are interpreted only after preceding symlinks.
			switch (component) {
				case undefined:
				case "":
				case ".":
					continue;
				case "..":
					target = dirname(target);
					continue;
			}
			const candidate = join(target, component);
			if (!lstatSync(candidate, { throwIfNoEntry: false })?.isSymbolicLink()) {
				target = candidate;
				continue;
			}

			// Bound cycles without rejecting valid repeated traversal through an alias.
			if (++hops > MAX_NATIVE_SYMLINK_HOPS)
				throw new CliError("Too many configuration symlinks.", "native_config_invalid");
			const link = readlinkSync(candidate);
			if (isAbsolute(link)) target = "/";
			remaining.unshift(...link.split("/"));
		}
		let original: string | null = null;
		try {
			original = readFileSync(target, "utf8");
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
		}

		this.path = target;
		this.original = original;
	}
	commit(document: unknown) {
		const digest = createHash("sha256").update(JSON.stringify(this.original)).digest("hex");
		mkdirSync(dirname(this.path), { recursive: true });
		const temporary = `${this.path}.${randomUUID()}.tmp`;
		try {
			writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { flag: "wx", mode: 0o600 });
			let current: string | null = null;
			try {
				current = readFileSync(this.path, "utf8");
			} catch (error) {
				if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
			}
			if (createHash("sha256").update(JSON.stringify(current)).digest("hex") !== digest)
				throw new CliError("Hook configuration changed during installation.", "native_config_changed");
			renameSync(temporary, this.path);
		} finally {
			rmSync(temporary, { force: true });
		}
	}
}
