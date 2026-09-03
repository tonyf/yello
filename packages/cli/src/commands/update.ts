import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { define } from "gunshi";
import { green } from "@/lib/format";
import { CliError, prettyArg, printDocument, success } from "@/lib/json-output";
import { requestWithTimeout } from "@/lib/request";
import { CLI_DISTRIBUTION, CLI_VERSION } from "@/lib/version";

const DEFAULT_INSTALLER_BASE_URL = "https://yello.sh";
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

function installerBaseUrl(): string {
	return (process.env.YELLO_INSTALLER_BASE_URL ?? DEFAULT_INSTALLER_BASE_URL).replace(/\/+$/, "");
}

function installerName(): "install.sh" | "install.ps1" {
	if (process.platform === "win32") return "install.ps1";
	if (process.platform === "darwin" || process.platform === "linux") return "install.sh";
	throw new CliError(`Self-update is not supported on ${process.platform}.`, "unsupported_platform");
}

function updaterCommand(path: string, version?: string): string[] {
	if (process.platform === "win32") {
		return [
			"powershell.exe",
			"-NoProfile",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			path,
			...(version ? ["-Version", version] : []),
			"-NonInteractive",
			"-Quiet",
			"-PrintVersion",
		];
	}
	return [
		"/bin/sh",
		path,
		...(version ? ["--version", version] : []),
		"--non-interactive",
		"--quiet",
		"--print-version",
	];
}

async function runInstaller(version?: string): Promise<string> {
	const name = installerName();
	let response: Response;
	try {
		response = await requestWithTimeout(
			`${installerBaseUrl()}/${name}`,
			{
				redirect: "follow",
			},
			30_000,
		);
	} catch (error) {
		throw new CliError(
			`Could not download the Yello installer: ${error instanceof Error ? error.message : String(error)}`,
			"update_failed",
		);
	}
	if (!response.ok) {
		throw new CliError(`Could not download the Yello installer (HTTP ${response.status}).`, "update_failed");
	}

	const root = await mkdtemp(join(tmpdir(), "yello-update-"));
	const path = join(root, name);
	try {
		await writeFile(path, await response.text(), { mode: 0o700 });
		if (process.platform !== "win32") await chmod(path, 0o700);
		const proc = Bun.spawn(updaterCommand(path, version), {
			env: { ...process.env, YELLO_NON_INTERACTIVE: "1" },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		if (exitCode !== 0) {
			throw new CliError(stderr.trim() || `The Yello installer exited with status ${exitCode}.`, "update_failed");
		}
		const installedVersion = stdout.trim().split(/\s+/).at(-1) ?? "";
		if (!VERSION_PATTERN.test(installedVersion)) {
			throw new CliError("The Yello installer did not report the installed version.", "update_failed");
		}
		return installedVersion;
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const updateCommand = define({
	name: "update",
	description: "Update a standalone Yello installation",
	args: {
		"target-version": { type: "string", description: "Install an exact X.Y.Z version" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const targetVersion = flags["target-version"];
		if (targetVersion && !VERSION_PATTERN.test(targetVersion)) {
			throw new CliError("--version must be an exact X.Y.Z version.", "invalid_arguments");
		}
		if (CLI_DISTRIBUTION !== "standalone") {
			throw new CliError(
				"This Yello installation is externally managed. Update it with: bun add -g @yellobook/cli@latest",
				"install_managed_externally",
				undefined,
				{ distribution: CLI_DISTRIBUTION },
			);
		}

		if (flags.pretty) {
			process.stderr.write(
				"WARNING: These beta-stage Yello binaries are not code-signed or notarized. Continue only if you trust yello.sh.\n",
			);
		}
		const toVersion = await runInstaller(targetVersion);
		const data = { fromVersion: CLI_VERSION, toVersion, changed: CLI_VERSION !== toVersion, unsigned: true };
		if (flags.pretty) {
			const message = data.changed
				? `Updated Yello from ${data.fromVersion} to ${data.toVersion}.`
				: `Yello ${data.toVersion} is already installed.`;
			console.log(`${green("✓")} ${message}`);
		} else {
			printDocument(success("update", data));
		}
	},
});

export default updateCommand;
