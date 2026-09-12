import { realpathSync } from "node:fs";

export function currentCliArguments(executable = process.execPath, entrypoint = Bun.main) {
	return entrypoint.startsWith("/$bunfs/") ? [executable] : [executable, "--no-env-file", entrypoint];
}

export function currentCliCommand(executable = process.execPath, entrypoint = Bun.main) {
	const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

	return currentCliArguments(executable, entrypoint).map(quote).join(" ");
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
