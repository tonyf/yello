/** Sign the final Mach-O after compilation, before execution or archiving. */
export function signMacOSExecutable(executablePath: string): void {
	for (const args of [
		["--force", "--sign", "-"],
		["--verify", "--strict", "--verbose=2"],
	]) {
		const result = Bun.spawnSync(["codesign", ...args, executablePath]);

		if (result.exitCode !== 0) {
			throw new Error(`codesign failed for ${executablePath}: ${result.stderr.toString()}`);
		}
	}
}

if (import.meta.main && process.platform === "darwin") {
	const executablePath = process.argv[2];

	if (!executablePath) throw new Error("Expected an executable path to sign");
	signMacOSExecutable(executablePath);
}
