import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";

const { values } = parseArgs({
	options: {
		kind: { type: "string", default: "chat" },
		id: { type: "string" },
		all: { type: "boolean", default: false },
		apply: { type: "boolean", default: false },
		"writers-stopped": { type: "boolean", default: false },
		help: { type: "boolean", default: false },
	},
});
if (values.help) {
	console.log(
		"bun run storage:migrate --kind chat (--id UUID | --all) [--apply --writers-stopped]\nDefaults to a read-only inventory. Stop every legacy writer before applying. Retains legacy tables for the rollback window.",
	);
	process.exit(0);
}
if (values.kind !== "chat" || Number(Boolean(values.id)) + Number(values.all) !== 1)
	throw new Error("Choose --kind chat and exactly one of --id UUID or --all");
if (values.apply && !values["writers-stopped"])
	throw new Error("--apply requires --writers-stopped: legacy writers must be stopped for the entire import");
const { db, dbPool } = await import("../src/db");
const { chat, conversationSource } = await import("../src/db/schema");
const { migrateChat } = await import("../src/features/chat/migration");
const { createS2Basin } = await import("../src/infra/s2");
try {
	const rows = await db
		.select({ id: chat.id, mode: conversationSource.mode })
		.from(chat)
		.leftJoin(conversationSource, eq(conversationSource.chatId, chat.id))
		.where(values.id ? eq(chat.id, values.id) : undefined);
	if (values.id && !rows.length) throw new Error("Conversation not found");
	for (const row of rows)
		console.log(
			JSON.stringify({
				kind: "chat",
				id: row.id,
				...(values.apply
					? await migrateChat(createS2Basin(), row.id)
					: { mode: row.mode ?? "legacy", dryRun: true }),
			}),
		);
} finally {
	await dbPool.close();
}
