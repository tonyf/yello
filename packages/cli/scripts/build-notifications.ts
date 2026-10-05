import { chmod, copyFile, cp, mkdir, rename, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { signMacOSExecutable } from "./sign-executable";

const packageRoot = resolve(import.meta.dir, "..");

const repositoryRoot = resolve(packageRoot, "../..");

const outputRoot = join(packageRoot, "dist", "notifications");

const terminalNotifier = {
	filename: "terminal-notifier-3.1.0.zip",
	url: "https://github.com/julienXX/terminal-notifier/releases/download/3.1.0/terminal-notifier-3.1.0.zip",
	sha256: "e969d4ae20287da1ba55495ae31dcedd8e9069deb8ce4eed24f6561a5fc3e4d5",
};

const snoreToast = {
	filename: "snoretoast-v0.9.1.tar.bz2",
	url: "https://download.kde.org/stable/snoretoast/snoretoast-v0.9.1.tar.bz2",
	sha256: "04992c99267a042281ebd935c0176c8fbc7ccce4a5225bfbfb3d3754a405a560",
};

async function run(command: string[]) {
	const child = Bun.spawn(command, { stdout: "inherit", stderr: "inherit" });

	if ((await child.exited) !== 0) throw new Error(`Notification helper build failed: ${command[0]}`);
}

async function download(source: { filename: string; url: string; sha256: string }) {
	const directory = join(outputRoot, ".downloads");
	const path = join(directory, source.filename);
	await mkdir(directory, { recursive: true });

	if (!(await Bun.file(path).exists())) {
		const response = await fetch(source.url, { signal: AbortSignal.timeout(120_000) });

		if (!response.ok) throw new Error(`Could not download ${source.filename}: HTTP ${response.status}`);
		const bytes = await response.arrayBuffer();

		if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== source.sha256)
			throw new Error(`Checksum verification failed for ${source.filename}`);
		await Bun.write(path, bytes);
	}

	const digest = new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");

	if (digest !== source.sha256) throw new Error(`Checksum verification failed for cached ${source.filename}`);

	return path;
}

async function buildMacOS(work: string, output: string, verify: boolean) {
	const archive = await download(terminalNotifier);
	await run(["unzip", "-q", archive, "-d", work]);
	const app = join(output, "Yello.app");
	await cp(join(work, "terminal-notifier.app"), app, { recursive: true });
	const plist = join(app, "Contents", "Info.plist");

	for (const [key, value] of [
		["CFBundleIdentifier", "sh.yello.notifications"],
		["CFBundleName", "Yello"],
		["CFBundleDisplayName", "Yello"],
		["CFBundleIconFile", "Yello"],
	] as const)
		await run(["plutil", "-replace", key, "-string", value, plist]);

	// Notification Center takes its icon from the app bundle. Do not redistribute
	// upstream's Apple Terminal icon or attempt to override identity at runtime.
	const resources = join(app, "Contents", "Resources");
	await rm(join(resources, "Terminal.icns"));
	const iconset = join(work, "Yello.iconset");
	await mkdir(iconset);

	for (const size of [16, 32, 128, 256, 512]) {
		for (const scale of [1, 2]) {
			const pixels = String(size * scale);
			await run([
				"sips",
				"-z",
				pixels,
				pixels,
				join(repositoryRoot, "packages", "web", "public", "logo512.png"),
				"--out",
				join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`),
			]);
		}
	}

	await run(["iconutil", "--convert", "icns", iconset, "--output", join(resources, "Yello.icns")]);
	const readme = await Bun.file(join(work, "README.markdown")).text();
	const license = readme.split("## License\n")[1];

	if (!license) throw new Error("The terminal-notifier archive is missing its license notice");
	const licenseText = license.trim() + "\n";
	await Bun.write(join(output, "licenses", "terminal-notifier-MIT.txt"), licenseText);
	// Setup installs the app separately from the release directory. Keep its
	// attribution with the app and include these resources in its signature.
	await Bun.write(join(resources, "terminal-notifier-MIT.txt"), licenseText);
	await copyFile(join(packageRoot, "native", "notifications", "README.md"), join(resources, "NOTICE.md"));
	const executable = join(app, "Contents", "MacOS", "terminal-notifier");
	await chmod(executable, 0o755);
	signMacOSExecutable(app);

	for (const architecture of ["x86_64", "arm64"]) await run(["lipo", executable, "-verify_arch", architecture]);

	if (verify) await run([executable, "-version"]);
}

async function buildWindows(work: string, output: string, architecture: string, verify: boolean) {
	const archive = await download(snoreToast);
	await run(["tar", "-xjf", archive, "-C", work]);
	const source = join(work, "snoretoast-v0.9.1");
	const patch = join(packageRoot, "native", "notifications", "snoretoast-yello.patch");
	const patchCommand = ["git", "-C", repositoryRoot, "apply", "--directory", relative(repositoryRoot, source)];
	await run([...patchCommand, "--check", patch]);
	await run([...patchCommand, patch]);
	const build = join(work, "build");
	await run([
		"cmake",
		"-S",
		source,
		"-B",
		build,
		"-A",
		architecture === "arm64" ? "ARM64" : "x64",
		"-DBUILD_EXAMPLES=OFF",
		"-DBUILD_STATIC_RUNTIME=ON",
	]);
	await run(["cmake", "--build", build, "--config", "Release", "--parallel", "4"]);
	const executable = join(output, "snoretoast.exe");
	await copyFile(join(build, "bin", "Release", "snoretoast.exe"), executable);

	if (verify) {
		await verifyWindowsArguments(executable);
		const activationNamedDirectory = join(work, "path--Embedding");
		await mkdir(activationNamedDirectory);
		const activationNamedExecutable = join(activationNamedDirectory, "snoretoast.exe");
		await copyFile(executable, activationNamedExecutable);
		await verifyWindowsArguments(activationNamedExecutable);
	}

	await copyFile(join(repositoryRoot, "packages", "web", "public", "logo192.png"), join(output, "logo.png"));

	// Ship the pinned upstream source and the applied patch alongside the
	// executable. No LGPL code is linked into the Bun CLI.
	await mkdir(join(output, "source"));
	await copyFile(archive, join(output, "source", snoreToast.filename));
	await copyFile(patch, join(output, "source", "snoretoast-yello.patch"));
	await copyFile(join(source, "COPYING.LGPL-3"), join(output, "licenses", "COPYING.LGPL-3"));
	await copyFile(join(source, "cmake", "cmakerc", "LICENSE.txt"), join(output, "licenses", "cmakerc-MIT.txt"));
	await copyFile(
		join(packageRoot, "native", "notifications", "COPYING.GPL-3"),
		join(output, "licenses", "COPYING.GPL-3"),
	);
}

async function verifyWindowsArguments(executable: string) {
	// Version exits before any toast or app registration. These cases prove that
	// -nowait is recognized and notification text/path cannot trigger COM mode.
	for (const args of [
		["-nowait", "-v"],
		["-nowait", "-t", "-Embedding", "-m", "before -Embedding after", "-v"],
		["-nowait", "-t", "before -Embedding after", "-m", "-Embedding", "-v"],
	]) {
		const child = Bun.spawn([executable, ...args], {
			stdout: "pipe",
			stderr: "pipe",
			signal: AbortSignal.timeout(10_000),
		});

		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);

		if (exitCode !== 0 || !`${stdout}${stderr}`.includes("SnoreToast version 0.9.1"))
			throw new Error(`SnoreToast argument regression: ${JSON.stringify(args)}\n${stdout}${stderr}`);
	}
}

/** Build only on a matching native runner. Linux uses the desktop's notify-send. */
export async function buildNotifications(target: string, verify = false): Promise<string | undefined> {
	if (/^linux-(x64|arm64)-(glibc|musl)$/.test(target)) return undefined;
	const match = /^(darwin|windows)-(x64|arm64)$/.exec(target);

	if (!match) throw new Error(`Unknown notification helper target: ${target}`);
	const platform = process.platform === "win32" ? "windows" : process.platform;

	if (target !== `${platform}-${process.arch}`)
		throw new Error(`Build ${target} notification helpers on its native OS and architecture.`);

	const output = join(outputRoot, target);
	const work = join(outputRoot, `.build-${target}`);
	await rm(work, { recursive: true, force: true });
	await rm(output, { recursive: true, force: true });
	await mkdir(work, { recursive: true });
	const staging = join(work, "output");
	await mkdir(join(staging, "licenses"), { recursive: true });

	if (platform === "darwin") await buildMacOS(work, staging, verify);
	else await buildWindows(work, staging, process.arch, verify);
	await copyFile(join(packageRoot, "native", "notifications", "README.md"), join(staging, "NOTICE.md"));
	await rename(staging, output);
	await rm(work, { recursive: true, force: true });

	return output;
}

if (import.meta.main) {
	const platform = process.platform === "win32" ? "windows" : process.platform;
	const target = process.argv[2] ?? `${platform}-${process.arch}${platform === "linux" ? "-glibc" : ""}`;
	const output = await buildNotifications(target, process.argv.includes("--verify"));
	console.log(output ? `Built notification helpers: ${output}` : "Linux notifications use the installed notify-send.");
}
