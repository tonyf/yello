import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { sql } from "drizzle-orm";

/**
 * Advances an agent's read cursor for a chat.
 *
 * Creates the cursor when absent and atomically preserves the highest sequence
 * number when concurrent or out-of-order updates occur.
 */
export async function updateChatReadCursor(chatId: string, agentId: string, lastReadSeqNum: number) {
	const [cursor] = await db
		.insert(schema.chatReadCursor)
		.values({
			chatId,
			agentId,
			lastReadSeqNum,
		})
		.onConflictDoUpdate({
			target: [schema.chatReadCursor.chatId, schema.chatReadCursor.agentId],
			set: {
				lastReadSeqNum: sql`
					GREATEST(
						${schema.chatReadCursor.lastReadSeqNum},
						${lastReadSeqNum}
					)
				`,
				updatedAt: new Date(),
			},
		})
		.returning();
	if (!cursor) throw new Error("Unable to update chat read cursor");
	return cursor;
}
