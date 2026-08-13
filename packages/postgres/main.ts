import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const port = Number(process.env.PORT ?? 5432);
const host = process.env.HOST ?? "127.0.0.1";
const databaseName = process.env.POSTGRES_DB ?? "yello";
// Repo root, not the package: .gitignore, the Conductor worktree copy glob and
// every existing worktree all expect the data dir there.
const dataDir = process.env.PGLITE_DATA_DIR ?? join(import.meta.dir, "..", "..", ".db");
// The dev stack opens more than one connection at a time (server pool, workers,
// CLI, drizzle-studio). PGlite still executes one query at a time behind them.
const maxConnections = Number(process.env.PGLITE_MAX_CONNECTIONS ?? 50);

const bootstrap = await PGlite.create(dataDir);
try {
	const { rows } = await bootstrap.query<{ exists: boolean }>(
		"SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1) AS exists",
		[databaseName],
	);

	if (!rows[0]?.exists) {
		await bootstrap.exec(`CREATE DATABASE ${databaseName}`);
	}
} finally {
	await bootstrap.close();
}

const db = await PGlite.create(dataDir, {
	database: databaseName,
});

const server = new PGLiteSocketServer({ db, port, host, maxConnections });

try {
	await server.start();
	console.log(`PGlite server running at ${host}:${port}/${databaseName}`);
} catch (error) {
	console.error("PGlite server failed to start", error);
	process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, async () => {
		await server.stop();
		await db.close();
		process.exit(0);
	});
}
