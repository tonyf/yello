import { join } from "node:path";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { allocateLoopbackPort } from "./ports";

const DATABASE_MARKER = "yello_cli_e2e";

export type PostgresInstance = {
	databaseUrl: string;
	process?: ManagedProcess;
	stop?: () => Promise<void>;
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

export async function startPostgres(repositoryRoot: string, temporaryRoot: string): Promise<PostgresInstance> {
	const external = process.env.YELLO_E2E_DATABASE_URL;

	if (external) {
		e2eDatabaseName(external);

		return { databaseUrl: external };
	}

	const port = allocateLoopbackPort();
	const databaseName = DATABASE_MARKER;

	const child = new ManagedProcess({
		name: "embedded PostgreSQL",
		command: [process.execPath, "run", "--cwd", "packages/postgres", "main.ts"],
		cwd: repositoryRoot,
		env: {
			...basicProcessEnvironment(),
			PORT: String(port),
			HOST: "127.0.0.1",
			POSTGRES_DB: databaseName,
			PGLITE_DATA_DIR: join(temporaryRoot, "postgres"),
		},
	});

	const stop = async () => {
		await child.stop();
	};

	try {
		await child.waitForLine(/PGlite server running at/, 60_000);
	} catch (error) {
		await stop();
		throw error;
	}

	return {
		databaseUrl: `postgresql://postgres:postgres@127.0.0.1:${port}/${databaseName}`,
		process: child,
		stop,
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
