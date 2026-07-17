/**
 * Build the npm-distributable CLI bundle: a single dist/index.js that runs
 * under Bun with no runtime dependencies. The bunli native build (`bun run
 * build`) stays the path for standalone binaries; this one feeds `bun pm
 * pack` / publish via prepack.
 */
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const packageRoot = resolve(import.meta.dir, "..");
const outFile = join(packageRoot, "dist", "index.js");

// The whole dist/ directory ships in the tarball (the bundle emits runtime
// assets next to itself), so stale artifacts — notably the 72MB bunli native
// binary — must never survive into a pack.
rmSync(join(packageRoot, "dist"), { recursive: true, force: true });

// Workspace code (including @yellobook/core and its pure-JS deps) is inlined;
// framework deps stay external and are declared as real dependencies —
// @bunli/core transitively needs @opentui/core's per-platform native
// packages, which cannot be bundled.
const result = await Bun.build({
	entrypoints: [join(packageRoot, "src", "index.ts")],
	target: "bun",
	minify: true,
	sourcemap: "none",
	outdir: join(packageRoot, "dist"),
	naming: "index.js",
	external: ["@bunli/core", "zod"],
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

if (/\bfrom\s*["']@yellobook\/core/.test(bundle) || /\brequire\(["']@yellobook\/core/.test(bundle)) {
	console.error("dist/index.js still imports @yellobook/core — the bundle must be self-contained.");
	process.exit(1);
}

console.log(`built ${outFile} (${(bundle.length / 1024 / 1024).toFixed(2)} MB)`);
