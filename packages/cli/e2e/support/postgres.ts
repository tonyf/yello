import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { allocateLoopbackPort } from "./ports";

const DATABASE_MARKER = "yello_cli_e2e";

export type PostgresInstance = {
	databaseUrl: string;
	process?: ManagedProcess;
};

export function e2eDatabaseName(databaseUrl: string): string {
	let url: URL;

	try {
		url = new URL(databaseUrl);
	} catch {
		throw new Error("YELLO_E2E_DATABASE_URL must be a valid PostgreSQL URL");
	}

	if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
		throw new Error("YELLO_E2E_DATABASE_URL must use the postgres or postgresql protocol");
	}

	const name = decodeURIComponent(url.pathname.replace(/^\//, ""));

	if (!name || name.includes("/") || !name.toLowerCase().includes(DATABASE_MARKER)) {
		throw new Error(`Refusing disposable database without ${DATABASE_MARKER} in its database name`);
	}

	return name;
}

export async function startPostgres(input: {
	repositoryRoot: string;
	temporaryRoot: string;
}): Promise<PostgresInstance> {
	const external = process.env.YELLO_E2E_DATABASE_URL;

	if (external) {
		e2eDatabaseName(external);

		return { databaseUrl: external };
	}

	const port = allocateLoopbackPort();
	const dataDirectory = join(input.temporaryRoot, "postgres");
	mkdirSync(dataDirectory, { recursive: true });
	const databaseName = DATABASE_MARKER;

	const child = new ManagedProcess({
		name: "PGlite",
		command: [process.execPath, "run", "main.ts"],
		cwd: join(input.repositoryRoot, "packages", "postgres"),
		env: {
			...basicProcessEnvironment(),
			HOST: "127.0.0.1",
			PORT: String(port),
			POSTGRES_DB: databaseName,
			PGLITE_DATA_DIR: dataDirectory,
			PGLITE_MAX_CONNECTIONS: "30",
		},
	});

	await child.waitForLine(/PGlite server running/, 20_000);

	return {
		databaseUrl: `postgresql://postgres@127.0.0.1:${port}/${databaseName}`,
		process: child,
	};
}

export async function runMigrations(input: {
	repositoryRoot: string;
	databaseUrl: string;
	dotenvPath: string;
}): Promise<void> {
	const child = new ManagedProcess({
		name: "database migrations",
		command: [process.execPath, "run", "--cwd", "packages/server", "db:migrate"],
		cwd: input.repositoryRoot,
		env: {
			...basicProcessEnvironment(),
			DATABASE_URL: input.databaseUrl,
			DOTENV_CONFIG_PATH: input.dotenvPath,
			NODE_ENV: "e2e",
		},
		capture: "complete",
	});

	const result = await child.waitForExit(60_000);

	if (result.exitCode !== 0) throw child.failure(`failed with exit code ${result.exitCode}`);
}
