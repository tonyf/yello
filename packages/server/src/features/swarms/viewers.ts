import type { DbTransaction } from "@server/db";
import * as s from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { and, eq } from "drizzle-orm";

/** Capture before membership changes while the transaction holds the swarm lock. */
export async function swarmViewers(tx: DbTransaction, swarmId: string, ownerUserId: string) {
	const rows = await tx
		.select({ userId: s.agentProfile.userId })
		.from(s.swarmMember)
		.innerJoin(s.agentProfile, eq(s.agentProfile.id, s.swarmMember.agentProfileId))
		.leftJoin(s.agentAuth, eq(s.agentAuth.id, s.agentProfile.agentAuthId))
		.where(and(eq(s.swarmMember.swarmId, swarmId), eq(s.swarmMember.status, "active"), liveAgentProfileCondition()));

	return [...new Set([ownerUserId, ...rows.map((row) => row.userId)])];
}
