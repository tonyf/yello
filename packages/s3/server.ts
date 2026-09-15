import { readFile } from "node:fs/promises";
import { awsPlugin, seedFromConfig } from "@emulators/aws";
import { createServer, filePersistence } from "@emulators/core";
import { z } from "zod";
import { S3_BUCKET } from "./config";

const snapshotSchema = z.object({
	collections: z.record(
		z.string(),
		z.object({
			items: z.array(z.object({ id: z.number(), created_at: z.string(), updated_at: z.string() }).passthrough()),
			autoId: z.number(),
			indexFields: z.array(z.string()),
		}),
	),
	data: z.record(z.string(), z.unknown()),
});

export async function startS3(options: { port: number; hostname?: string; statePath?: string }) {
	const { app, store } = createServer(awsPlugin);
	const persistence = options.statePath ? filePersistence(options.statePath) : undefined;

	if (options.statePath) {
		// Only a missing file starts fresh; unreadable/corrupt state must not be overwritten.
		const saved = await readFile(options.statePath, "utf8").catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return null;
			throw error;
		});

		if (saved !== null) store.restore(snapshotSchema.parse(JSON.parse(saved)));
	}

	seedFromConfig(store, "", { s3: { buckets: [{ name: S3_BUCKET, region: "us-east-1" }] } });
	await persistence?.save(JSON.stringify(store.snapshot()));

	// Serialize requests so each successful mutation is durable before it is acknowledged.
	let pending = Promise.resolve();

	const server = Bun.serve({
		hostname: options.hostname ?? "127.0.0.1",
		port: options.port,
		error(error) {
			console.error("Emulate S3 request failed:", error);

			return new Response("Local S3 request failed; check the S3 dev server logs", { status: 500 });
		},
		fetch(request) {
			const response = pending.then(async () => {
				const previous = store.snapshot();
				const result = await app.fetch(request);

				if (persistence && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
					try {
						await persistence.save(JSON.stringify(store.snapshot()));
					} catch (error) {
						store.restore(previous);
						throw error;
					}
				}

				return result;
			});

			// Bun reports request errors as HTTP 500; a failed request must not poison the queue.
			pending = response.then(
				() => {},
				() => {},
			);

			return response;
		},
	});

	return server;
}
