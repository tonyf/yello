import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PRIVACY_RUNTIME_VERSION, privacyRuntimeName } from "../src/lib/privacy/manifest";
import { PrivacyTarget, privacyTarget } from "../src/lib/privacy/platform";
import { signMacOSExecutable } from "./sign-executable";

const packageRoot = resolve(import.meta.dir, "..");

async function run(args: string[]) {
	const proc = Bun.spawn(args, { stdout: "inherit", stderr: "inherit" });

	if ((await proc.exited) !== 0) throw new Error(`Privacy build failed: ${args[0]}`);
}

export async function buildPrivacy(target: PrivacyTarget) {
	if (target !== privacyTarget()) throw new Error(`Build ${target} on its native OS, architecture, and libc.`);
	const source = join(packageRoot, "native", "privacy");
	const build = join(source, "build", target);
	const output = join(packageRoot, "dist", "privacy", target);
	await mkdir(output, { recursive: true });
	await run([
		"cmake",
		"-S",
		source,
		"-B",
		build,
		"-DCMAKE_BUILD_TYPE=Release",
		`-DCMAKE_INSTALL_PREFIX=${output}`,
		...(process.platform === "win32" ? ["-A", process.arch === "arm64" ? "ARM64" : "x64"] : []),
		// GGML's ARM kernels require Clang; its Windows ARM build rejects MSVC.
		...(process.platform === "win32" && process.arch === "arm64" ? ["-T", "ClangCL"] : []),
	]);
	await run(["cmake", "--build", build, "--config", "Release", "--parallel", "4"]);
	await run(["ctest", "--test-dir", build, "-C", "Release", "--output-on-failure"]);
	await rm(output, { recursive: true, force: true });
	await run(["cmake", "--install", build, "--config", "Release", "--component", "privacy"]);

	if (process.platform === "darwin") signMacOSExecutable(join(output, privacyRuntimeName()));
	const version = Bun.spawnSync([join(output, privacyRuntimeName()), "--version"]);

	if (version.exitCode !== 0 || version.stdout.toString().trim() !== PRIVACY_RUNTIME_VERSION)
		throw new Error("The native privacy build and CLI expect different revisions");

	// A static build must not accidentally start shipping a development library.
	const files = await readdir(output);

	if (files.some((file) => /\.(dylib|so|dll)$/.test(file)))
		throw new Error("Unexpected shared privacy runtime library");

	return output;
}

if (import.meta.main) await buildPrivacy(PrivacyTarget.parse(process.argv[2] ?? privacyTarget()));
