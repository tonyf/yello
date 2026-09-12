/**
 * Build the npm-distributable CLI bundle: a single dist/index.js that runs
 * under Bun with no runtime dependencies. `bun run build` stays the path for
 * the standalone compiled binary; this one feeds `bun pm pack` / publish via
 * prepack.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const packageRoot = resolve(import.meta.dir, "..");

const outFile = join(packageRoot, "dist", "index.js");

// Everything is inlined, including the pure-JS Agent Auth and gunshi packages.
// The published package therefore declares no runtime dependencies.
const result = await Bun.build({
	entrypoints: [join(packageRoot, "src", "index.ts")],
	target: "bun",
	minify: true,
	sourcemap: "external",
	define: { YELLO_DISTRIBUTION: JSON.stringify("npm") },
	outdir: join(packageRoot, "dist"),
	naming: "index.js",
});

if (!result.success) {
	for (const log of result.logs) console.error(log);
	process.exit(1);
}

const SHEBANG = "#!/usr/bin/env bun";

let bundle = readFileSync(outFile, "utf-8");

if (!bundle.startsWith("#!")) {
	bundle = `${SHEBANG}\n${bundle}`;
	writeFileSync(outFile, bundle);
} else if (!bundle.startsWith(SHEBANG)) {
	bundle = `${SHEBANG}\n${bundle.slice(bundle.indexOf("\n") + 1)}`;
	writeFileSync(outFile, bundle);
}

chmodSync(outFile, 0o755);

// Inject into the exact bundle published to npm; CI uploads its matching map separately.
const inject = Bun.spawn(
	["bun", "x", "--no-install", "sentry-cli", "sourcemaps", "inject", outFile, `${outFile}.map`],
	{
		cwd: packageRoot,
		stdout: "inherit",
		stderr: "inherit",
	},
);

if ((await inject.exited) !== 0) throw new Error("Sentry debug ID injection failed");

if (/\bfrom\s*["']@yellobook\//.test(bundle) || /\brequire\(["']@yellobook\//.test(bundle)) {
	console.error("dist/index.js still imports a workspace package — the bundle must be self-contained.");
	process.exit(1);
}

console.log(`built ${outFile} (${(bundle.length / 1024 / 1024).toFixed(2)} MB)`);
