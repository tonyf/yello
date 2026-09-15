import { randomUUID } from "node:crypto";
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

export async function startPostgres(): Promise<PostgresInstance> {
	const external = process.env.YELLO_E2E_DATABASE_URL;

	if (external) {
		e2eDatabaseName(external);

		return { databaseUrl: external };
	}

	const port = allocateLoopbackPort();
	const databaseName = DATABASE_MARKER;
	const containerName = `yello-cli-e2e-${randomUUID()}`;
	const docker = Bun.which("docker");

	if (!docker) {
		throw new Error("CLI E2E requires Docker or YELLO_E2E_DATABASE_URL pointing to disposable PostgreSQL 17");
	}

	// PGlite's socket multiplexer shares protocol state across connections, which
	// can bind one client's parameters to another client's query under concurrency.
	// This suite needs independent PostgreSQL sessions, including real transactions.
	const child = new ManagedProcess({
		name: "PostgreSQL 17",
		command: [
			docker,
			"run",
			"--rm",
			"--name",
			containerName,
			"--publish",
			`127.0.0.1:${port}:5432`,
			"--env",
			`POSTGRES_DB=${databaseName}`,
			"--env",
			"POSTGRES_PASSWORD=postgres",
			"postgres:17",
		],
	});

	const stop = async () => {
		const cleanup = new ManagedProcess({
			name: "PostgreSQL container cleanup",
			command: [docker, "rm", "--force", containerName],
		});

		const result = await cleanup.waitForExit(10_000);

		if (result.exitCode !== 0 && !result.stderr.includes("No such container")) {
			throw cleanup.failure(`failed with exit code ${result.exitCode}`);
		}

		await child.waitForExit(10_000);
	};

	try {
		// initdb also starts a temporary server, but it listens only on a Unix
		// socket. Wait for the TCP server's readiness before starting migrations.
		let listening = false;
		await child.waitForLine(
			(line) => {
				if (line.includes('listening on IPv4 address "0.0.0.0"')) listening = true;

				return listening && line.includes("database system is ready to accept connections");
			},
			90_000,
			"stderr",
		);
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
