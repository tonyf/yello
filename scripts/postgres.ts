import { PGlite } from "@electric-sql/pglite";
import { createServer } from "pglite-server";

const port = Number(process.env.PORT);
const databaseName = "doubledescent";

const bootstrap = await PGlite.create(".db");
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

const db = await PGlite.create(".db", {
	database: databaseName,
});

const server = createServer(db);

server.on("error", (error) => {
	console.error("PGlite server failed to start", error);
	process.exit(1);
});

server.listen(port, () => {
	console.log(`PGlite server running on port ${port}`);
});
