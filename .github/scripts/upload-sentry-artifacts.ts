import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const surface = process.argv[2];
if (surface !== "web" && surface !== "server" && surface !== "cli") {
	throw new Error("Expected a Sentry surface: web, server, or cli");
}

const projectVariable = `SENTRY_PROJECT_${surface.toUpperCase()}`;
for (const name of ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", projectVariable]) {
	if (!process.env[name]) throw new Error(`Configure GitHub Actions ${name} before uploading Sentry artifacts`);
}
const release =
	surface === "cli"
		? `yello-cli@${(await Bun.file(resolve(root, "packages/cli/package.json")).json()).version}`
		: process.env.SENTRY_RELEASE;
if (!release) throw new Error("SENTRY_RELEASE must match the deployed commit SHA");

async function upload(args: string[]) {
	const child = Bun.spawn(["bun", "x", "--no-install", "sentry-cli", "sourcemaps", "upload", ...args], {
		cwd: root,
		env: { ...process.env, SENTRY_PROJECT: process.env[projectVariable], SENTRY_RELEASE: release },
		stdout: "inherit",
		stderr: "inherit",
	});
	if ((await child.exited) !== 0) throw new Error(`Sentry artifact upload failed for ${surface}`);
}

const sourceOptions = ["--ext", "ts", "--ext", "tsx", "--ignore", "*.test.*", "--no-rewrite", "--strict", "--wait"];
if (surface === "web") {
	await upload(["packages/web/dist", "--validate", "--strict", "--wait"]);
} else if (surface === "server") {
	// Production runs TypeScript directly from /app; there is no generated server bundle/map.
	await upload(["packages/server/src", "--url-prefix", "/app/packages/server/src", ...sourceOptions]);
} else {
	// npm ships index.js; native executables resolve embedded maps to these original sources.
	await upload(["packages/cli/dist/index.js", "packages/cli/dist/index.js.map", "--validate", "--strict", "--wait"]);
	for (const packageName of ["cli", "server"]) {
		const sourcePath = `packages/${packageName}/src`;
		await upload([sourcePath, "--url-prefix", `app:///${sourcePath}`, ...sourceOptions]);
	}
}
