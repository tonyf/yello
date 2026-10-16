import { mcpCloudMessage, mcpCloudPolicy } from "@server/db/schema";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";

/** Delivery and retention use the same approved filter and source-position window. */
export function cloudPolicyMessageRange() {
	return and(
		eq(mcpCloudMessage.bindingId, mcpCloudPolicy.bindingId),
		gt(mcpCloudMessage.journalPosition, mcpCloudPolicy.activationPosition),
		or(isNull(mcpCloudPolicy.chatId), eq(mcpCloudPolicy.chatId, mcpCloudMessage.chatId)),
		sql`${mcpCloudMessage.position}::numeric >= coalesce(${mcpCloudPolicy.startPositions} ->> ${mcpCloudMessage.streamKey}, '0')::numeric`,
		or(
			isNull(mcpCloudPolicy.endPositions),
			sql`${mcpCloudMessage.position}::numeric < (${mcpCloudPolicy.endPositions} ->> ${mcpCloudMessage.streamKey})::numeric`,
		),
	);
}
