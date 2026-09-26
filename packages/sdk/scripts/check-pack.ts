// Packs the SDK, installs the tarball into a project outside the workspace, and
// typechecks test/consumer.ts with full library checking. Fails if the published
// declarations reference unpublished packages or lose route types.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");

const project = await mkdtemp(path.join(tmpdir(), "yello-sdk-consumer-"));

try {
	await Bun.$`bun pm pack --destination ${project} --quiet`.cwd(root);
	const tarball = (await Array.fromAsync(new Bun.Glob("*.tgz").scan(project)))[0];

	if (!tarball) throw new Error("bun pm pack produced no tarball");

	// dist/ bundles Hono, whose MIT license must travel with every copy.
	const packed = await Bun.$`tar -tzf ${path.join(project, tarball)}`.text();

	if (!packed.split("\n").includes("package/THIRD-PARTY-NOTICES"))
		throw new Error("The tarball omits THIRD-PARTY-NOTICES for bundled dependencies.");

	await Bun.write(
		path.join(project, "package.json"),
		JSON.stringify({ type: "module", dependencies: { "@yellobook/sdk": `file:./${tarball}`, typescript: "^5.9.3" } }),
	);
	await Bun.write(
		path.join(project, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				target: "ES2022",
				module: "ESNext",
				moduleResolution: "bundler",
				lib: ["ES2022", "DOM", "DOM.Iterable"],
				strict: true,
				noEmit: true,
				skipLibCheck: false,
				types: [],
			},
			files: ["consumer.ts"],
		}),
	);
	await Bun.write(path.join(project, "consumer.ts"), Bun.file(path.join(root, "test/consumer.ts")));
	await Bun.$`bun install --silent`.cwd(project);
	await Bun.$`bunx tsc -p .`.cwd(project);
	console.log("SDK tarball typechecks in a clean consumer project.");
} finally {
	await rm(project, { recursive: true, force: true });
}
