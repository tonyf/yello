import { resolve } from "node:path";
import { S3_BUCKET } from "./config";
import { startS3 } from "./server";

const statePath = process.env.YELLO_S3_STATE_PATH ?? resolve(import.meta.dir, "../../.data/s3/state.json");

const server = await startS3({
	port: Number(process.env.PORT ?? 4007),
	hostname: process.env.HOST ?? "127.0.0.1",
	statePath,
});

console.log(`Emulate S3 listening at ${server.url} (bucket: ${S3_BUCKET}, state: ${statePath})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, async () => {
		await server.stop(false);
		process.exit(0);
	});
}
