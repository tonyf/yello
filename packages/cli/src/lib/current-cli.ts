export function currentCliArguments(executable = process.execPath, entrypoint = Bun.main) {
	return entrypoint.startsWith("/$bunfs/") ? [executable] : [executable, "--no-env-file", entrypoint];
}

export function currentCliCommand(executable = process.execPath, entrypoint = Bun.main) {
	const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

	return currentCliArguments(executable, entrypoint).map(quote).join(" ");
}
