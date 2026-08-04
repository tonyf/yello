import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { reconcileAuthSchema } from "./auth-schema-generation";

const serverDirectory = resolve(import.meta.dir, "..");
const repositoryRoot = resolve(serverDirectory, "../..");
const targetPath = resolve(serverDirectory, "src/db/schema/auth.ts");
const biomePath = resolve(repositoryRoot, "node_modules/.bin/biome");
const checkMode = process.argv.slice(2).includes("--check");

async function run(command: string[], options: { cwd: string; env?: Record<string, string | undefined> }) {
	const child = Bun.spawn(command, {
		cwd: options.cwd,
		env: options.env,
		stdout: "inherit",
		stderr: "inherit",
	});
	const exitCode = await child.exited;
	if (exitCode !== 0) {
		throw new Error(`Command failed with exit code ${exitCode}: ${command.join(" ")}`);
	}
}

const temporaryDirectory = await mkdtemp(resolve(tmpdir(), "yello-auth-schema-"));
try {
	const result = await reconcileAuthSchema({
		targetPath,
		temporaryDirectory,
		check: checkMode,
		runGenerator: async (outputPath) => {
			await run(
				[
					"bunx",
					"--bun",
					"@better-auth/cli@1.4.21",
					"generate",
					"--output",
					outputPath,
					"--config",
					resolve(serverDirectory, "src/features/auth/auth.ts"),
					"--yes",
				],
				{
					cwd: temporaryDirectory,
					// Importing the auth config constructs a lazy pg Pool but does not connect. A
					// closed local port keeps schema generation independent of a live database.
					env: {
						...process.env,
						DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://127.0.0.1:1/yello_auth_schema_generation",
					},
				},
			);
		},
		formatSchema: async (schemaPath) => {
			await run([biomePath, "check", "--write", "--linter-enabled=false", schemaPath], {
				cwd: repositoryRoot,
				env: process.env,
			});
		},
	});
	console.log(result === "checked" ? "Auth schema is current." : `Wrote ${targetPath}`);
} finally {
	await rm(temporaryDirectory, { recursive: true, force: true });
}
