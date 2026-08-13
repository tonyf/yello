/** Enqueue durable deletion for S2 chat streams that no longer have Postgres chat metadata. */
import "dotenv/config";
import { S2 } from "@s2-dev/streamstore";
import { dbPool } from "../src/db";
import { chatStreamName } from "../src/infra/s2";

const CHUNK_SIZE = 500;

function requireConfig(name: "S2_ACCESS_TOKEN" | "S2_BASIN") {
	const value = process.env[name];
	if (!value) throw new Error(`Missing required environment variable: ${name}`);
	return value;
}

async function enqueueMissingChatStreams(streamNames: string[], prefix: string) {
	const chatIds = streamNames.map((stream) => stream.slice(prefix.length)).filter(Boolean);
	if (chatIds.length === 0) return 0;

	const existing = await dbPool.unsafe<{ id: string }[]>(`SELECT id FROM chat WHERE id = ANY($1::text[])`, [chatIds]);
	const existingIds = new Set(existing.map((row) => row.id));
	const orphanIds = chatIds.filter((id) => !existingIds.has(id));
	if (orphanIds.length === 0) return 0;

	await dbPool.unsafe(
		`INSERT INTO external_sync_job (id, kind, "subjectId")
		SELECT gen_random_uuid()::text, 's2_chat_stream_delete', orphan.chat_id
		FROM unnest($1::text[]) AS orphan(chat_id)
		ON CONFLICT (kind, "subjectId") DO UPDATE SET
			version = external_sync_job.version + 1,
			status = 'pending',
			"availableAt" = now(),
			"updatedAt" = now(),
			"claimToken" = NULL,
			"claimedAt" = NULL,
			"claimExpiresAt" = NULL`,
		[orphanIds],
	);
	return orphanIds.length;
}

try {
	const accessToken = requireConfig("S2_ACCESS_TOKEN");
	const basinName = requireConfig("S2_BASIN");
	const basinEndpoint = process.env.S2_BASIN_ENDPOINT;
	const s2 = new S2({
		accessToken,
		...(basinEndpoint ? { endpoints: { basin: basinEndpoint } } : {}),
	});
	const prefix = chatStreamName("");
	let scanned = 0;
	let enqueued = 0;
	let chunk: string[] = [];

	for await (const stream of s2.basin(basinName).streams.listAll({ prefix, limit: 1000 })) {
		scanned += 1;
		chunk.push(stream.name);
		if (chunk.length >= CHUNK_SIZE) {
			enqueued += await enqueueMissingChatStreams(chunk, prefix);
			chunk = [];
		}
	}
	if (chunk.length > 0) enqueued += await enqueueMissingChatStreams(chunk, prefix);

	console.info("[s2-chat-reconciliation] cleanup enqueued", { scanned, enqueued });
} catch (error) {
	console.error("[s2-chat-reconciliation] failed", {
		errorCode: error instanceof Error ? error.name : "NonError",
	});
	process.exitCode = 1;
} finally {
	await dbPool.close();
}
