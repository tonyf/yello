import { chmod, copyFile, cp, mkdir, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { PrivacyTarget, privacyTarget } from "../src/lib/privacy/platform";
import { buildNotifications } from "./build-notifications";
import { buildPrivacy } from "./build-privacy";
import { signMacOSExecutable } from "./sign-executable";

type ReleaseTarget = {
	name: string;
	bunTarget: Bun.Build.CompileTarget;
	windows: boolean;
};

const targets: ReleaseTarget[] = [
	{ name: "linux-x64-glibc", bunTarget: "bun-linux-x64", windows: false },
	{ name: "linux-arm64-glibc", bunTarget: "bun-linux-arm64", windows: false },
	{ name: "linux-x64-musl", bunTarget: "bun-linux-x64-musl", windows: false },
	{ name: "linux-arm64-musl", bunTarget: "bun-linux-arm64-musl", windows: false },
	{ name: "darwin-x64", bunTarget: "bun-darwin-x64", windows: false },
	{ name: "darwin-arm64", bunTarget: "bun-darwin-arm64", windows: false },
	{ name: "windows-x64", bunTarget: "bun-windows-x64", windows: true },
	{ name: "windows-arm64", bunTarget: "bun-windows-arm64", windows: true },
];

const packageRoot = resolve(import.meta.dir, "..");

const repositoryRoot = resolve(packageRoot, "../..");

const releaseRoot = join(packageRoot, "dist", "release");

const version = z
	.object({ version: z.string() })
	.parse(await Bun.file(join(packageRoot, "package.json")).json()).version;

const pluginVersion = z
	.object({ version: z.string() })
	.parse(await Bun.file(join(packageRoot, "skill", ".codex-plugin", "plugin.json")).json()).version;

if (pluginVersion !== version) {
	throw new Error(`CLI version ${version} does not match bundled plugin version ${pluginVersion}`);
}

const requested = process.argv.slice(2);

if (requested.includes("--all"))
	throw new Error(
		"Build native privacy helpers on their matching runners. Use the release matrix for all targets, or pass one target locally.",
	);

const requestedNames = requested.length === 0 ? [privacyTarget()] : requested;

const selected = requestedNames.map((name) => {
	const target = targets.find((candidate) => candidate.name === name);

	if (!target) throw new Error(`Unknown release target: ${name}`);

	return target;
});

if (selected.some((target) => target.name.startsWith("darwin-")) && process.platform !== "darwin") {
	throw new Error("macOS release archives must be built on macOS so their signatures can be created and verified");
}

async function run(command: string[], cwd: string): Promise<void> {
	const proc = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
	const exitCode = await proc.exited;

	if (exitCode !== 0) throw new Error(`${command[0]} exited with status ${exitCode}`);
}

async function archive(stage: string, artifactPath: string, windows: boolean, files: string[]): Promise<void> {
	const artifactName = basename(artifactPath);

	if (!windows) {
		await run(["tar", "-czf", artifactPath, ...files], stage);

		return;
	}

	if (process.platform === "win32") {
		await run(
			[
				"powershell.exe",
				"-NoProfile",
				"-Command",
				`Compress-Archive -LiteralPath ${files.map((file) => `'${file.replaceAll("'", "''")}'`).join(",")} -DestinationPath '${artifactPath.replaceAll("'", "''")}' -Force`,
			],
			stage,
		);

		return;
	}

	await run(["zip", "-q", "-r", artifactPath, ...files], stage);
	console.log(`archived ${artifactName}`);
}

async function sha256(path: string): Promise<string> {
	const hasher = new Bun.CryptoHasher("sha256");

	for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);

	return hasher.digest("hex");
}

await mkdir(releaseRoot, { recursive: true });

for (const target of selected) {
	// C++ artifacts must be built on the matching runner. Musl builds supply a
	// helper compiled inside Alpine; Bun itself can still cross-compile the CLI.
	const nativeTarget = PrivacyTarget.parse(target.name);

	const privacy = process.env.YELLO_PRIVACY_BUILD_DIR
		? resolve(process.env.YELLO_PRIVACY_BUILD_DIR)
		: await buildPrivacy(nativeTarget);

	const notifications = await buildNotifications(target.name);

	const stage = join(releaseRoot, `.stage-${target.name}`);
	await rm(stage, { recursive: true, force: true });
	await mkdir(stage, { recursive: true });
	const executableName = target.windows ? "yello.exe" : "yello";
	const executablePath = join(stage, executableName);

	const compile: Bun.CompileBuildOptions = {
		target: target.bunTarget,
		outfile: executablePath,
		autoloadDotenv: false,
		autoloadBunfig: false,
	};

	if (target.windows && process.platform === "win32")
		compile.windows = {
			title: "Yello CLI",
			publisher: "Yello",
			version,
			description: "Yello command-line interface for people and agents",
			copyright: `Copyright ${new Date().getUTCFullYear()} Yello`,
		};

	const result = await Bun.build({
		entrypoints: [join(packageRoot, "src", "index.ts")],
		compile,
		bytecode: true,
		format: "esm",
		minify: true,
		// Bun embeds and resolves these maps inside the executable before Sentry captures errors.
		sourcemap: "linked",
		define: {
			"process.env.NODE_ENV": JSON.stringify("production"),
			YELLO_DISTRIBUTION: JSON.stringify("standalone"),
		},
	});

	if (!result.success) {
		for (const log of result.logs) console.error(log);
		process.exit(1);
	}

	if (!target.windows) await chmod(executablePath, 0o755);

	if (target.name.startsWith("darwin-")) {
		// Ensure the final compiled Mach-O has a valid signature before distribution.
		// Ad-hoc signing needs no Developer ID and must precede archiving and checksums.
		signMacOSExecutable(executablePath);
	}

	await copyFile(join(repositoryRoot, "packages", "cli", "LICENSE"), join(stage, "LICENSE"));
	await cp(privacy, join(stage, "privacy"), { recursive: true });

	if (notifications) await cp(notifications, join(stage, "notifications"), { recursive: true });

	const extension = target.windows ? "zip" : "tar.gz";
	const artifactPath = join(releaseRoot, `yello-v${version}-${target.name}.${extension}`);
	await rm(artifactPath, { force: true });
	await archive(stage, artifactPath, target.windows, [
		executableName,
		"LICENSE",
		"privacy",
		...(notifications ? ["notifications"] : []),
	]);
	const digest = await sha256(artifactPath);
	await Bun.write(`${artifactPath}.sha256`, `${digest}  ${basename(artifactPath)}\n`);
	const privacyArchive = join(releaseRoot, `yello-privacy-v${version}-${target.name}.${extension}`);
	await rm(privacyArchive, { force: true });
	await archive(privacy, privacyArchive, target.windows, [
		target.windows ? "yello-privacy.exe" : "yello-privacy",
		"licenses",
	]);
	await Bun.write(`${privacyArchive}.sha256`, `${await sha256(privacyArchive)}  ${basename(privacyArchive)}\n`);
	await rm(stage, { recursive: true, force: true });
	console.log(`built ${basename(artifactPath)} (${(Bun.file(artifactPath).size / 1024 / 1024).toFixed(2)} MB)`);
}
