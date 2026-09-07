import type { S2Basin } from "@s2-dev/streamstore";
import { type DbTransaction, db } from "@server/db";
import { conversationSource } from "@server/db/schema/conversation-source";
import type { SourceDescriptor } from "@server/protocol/streams";
import { eq } from "drizzle-orm";
import { provisionSourceStream } from "./backend";
import { StreamError } from "./errors";

export type SourceRow = typeof conversationSource.$inferSelect;
export function describeSource(row: SourceRow): SourceDescriptor {
	return { kind: "chat", id: row.chatId, generation: row.id };
}
/** Caller must authorize the resource before resolving or provisioning its source. */
export async function resolveConversationSource(
	_kind: SourceDescriptor["kind"],
	id: string,
	database: typeof db | DbTransaction = db,
): Promise<SourceRow> {
	const where = eq(conversationSource.chatId, id);
	const [existing] = await database.select().from(conversationSource).where(where);
	if (existing) return existing;
	await database
		.insert(conversationSource)
		.values({ chatId: id })
		.onConflictDoNothing();
	const [created] = await database.select().from(conversationSource).where(where);
	if (!created) throw new StreamError("stream_unavailable", "Conversation source is unavailable.", 503);
	return created;
}
export async function insertConversationSource(tx: DbTransaction, _kind: SourceDescriptor["kind"], id: string) {
	await tx
		.insert(conversationSource)
		.values({ chatId: id, mode: "s2" })
		.onConflictDoNothing();
}
export async function provisionConversationSource(row: SourceRow, basin: S2Basin) {
	if (row.provisionedAt) return;
	await provisionSourceStream(basin, describeSource(row));
	await db.update(conversationSource).set({ provisionedAt: new Date() }).where(eq(conversationSource.id, row.id));
}
export function assertSourceMode(row: SourceRow, mode: "legacy" | "s2") {
	if (row.mode !== mode || (mode === "s2" && row.importId !== null && row.importManifestSeqNum === null))
		throw new StreamError(
			"stream_migration_required",
			row.mode === "migrating"
				? "This conversation is being migrated. Retry after migration completes."
				: "This writer does not support the conversation's storage version. Upgrade or migrate before sending.",
			409,
		);
}
