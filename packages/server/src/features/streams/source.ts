import type { S2Basin } from "@s2-dev/streamstore";
import { type DbTransaction, db } from "@server/db";
import { conversationSource } from "@server/db/schema/conversation-source";
import type { SourceDescriptor } from "@server/protocol/streams";
import { eq } from "drizzle-orm";
import { provisionSourceStream } from "./backend";
import { StreamError } from "./errors";

export type SourceRow = typeof conversationSource.$inferSelect;
export function describeSource(row: SourceRow): SourceDescriptor {
	return { kind: row.chatId ? "chat" : "swarm", id: (row.chatId ?? row.swarmId) as string, generation: row.id };
}
/** Caller must authorize the resource before resolving or provisioning its source. */
export async function resolveConversationSource(
	kind: SourceDescriptor["kind"],
	id: string,
	database: typeof db | DbTransaction = db,
): Promise<SourceRow> {
	const where = kind === "chat" ? eq(conversationSource.chatId, id) : eq(conversationSource.swarmId, id);
	const [existing] = await database.select().from(conversationSource).where(where);
	if (existing) return existing;
	await database
		.insert(conversationSource)
		.values(kind === "chat" ? { chatId: id } : { swarmId: id, mode: "postgres" })
		.onConflictDoNothing();
	const [created] = await database.select().from(conversationSource).where(where);
	if (!created) throw new StreamError("stream_unavailable", "Conversation source is unavailable.", 503);
	return created;
}
export async function insertConversationSource(tx: DbTransaction, kind: SourceDescriptor["kind"], id: string) {
	await tx
		.insert(conversationSource)
		.values({
			...(kind === "chat" ? { chatId: id } : { swarmId: id, mode: "postgres" }),
			mode: kind === "chat" ? "s2" : "postgres",
		})
		.onConflictDoNothing();
}
export async function provisionConversationSource(row: SourceRow, basin: S2Basin) {
	if (row.provisionedAt) return;
	await provisionSourceStream(basin, describeSource(row));
	await db.update(conversationSource).set({ provisionedAt: new Date() }).where(eq(conversationSource.id, row.id));
}
export function assertSourceMode(row: SourceRow, mode: "legacy" | "s2" | "postgres") {
	if (row.mode !== mode || (mode === "s2" && row.importId !== null && row.importManifestSeqNum === null))
		throw new StreamError(
			"stream_migration_required",
			row.mode === "migrating"
				? "This conversation is being migrated. Retry after migration completes."
				: "This writer does not support the conversation's storage version. Upgrade or migrate before sending.",
			409,
		);
}
