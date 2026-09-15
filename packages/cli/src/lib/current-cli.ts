import { realpathSync } from "node:fs";

export function currentCliArguments(executable = process.execPath, entrypoint = Bun.main) {
	return entrypoint.startsWith("/$bunfs/") ? [executable] : [executable, "--no-env-file", entrypoint];
}

export function currentCliCommand(executable = process.execPath, entrypoint = Bun.main) {
	return currentCliArguments(executable, entrypoint).map(shellWord).join(" ");
}

/** Bare commands are safe only when PATH selects this standalone installation. */
export function nativeCliCommand(executable = process.execPath, entrypoint = Bun.main, resolved = Bun.which("yello")) {
	if (entrypoint.startsWith("/$bunfs/") && resolved) {
		try {
			if (realpathSync(resolved) === realpathSync(executable)) return "yello";
		} catch {
			/* Missing executables use the known invocation below. */
		}
	}

	return currentCliCommand(executable, entrypoint);
}

/** Quote argument values once for commands copied into a shell. */
export function shellWord(value: string): string {
	return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function cliCommand(args: string[], command = nativeCliCommand()): string {
	return [command, ...args.map(shellWord)].join(" ");
}
