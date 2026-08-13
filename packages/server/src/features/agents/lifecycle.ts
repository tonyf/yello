import * as schema from "@server/db/schema";
import { eq, gt, isNull, or } from "drizzle-orm";

/** Persistent agents stay live until disabled; ephemeral agents also expire. */
export function isLiveAgent() {
	return or(
		eq(schema.agent.kind, "persistent"),
		isNull(schema.agent.expiresAt),
		gt(schema.agent.expiresAt, new Date()),
	);
}
