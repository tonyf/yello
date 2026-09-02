import type { AgentAuthEvent } from "@better-auth/agent-auth";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

/**
 * Persistent identities exist independently of a runtime. Ephemeral identities
 * exist only while their one bound runtime is active and unexpired.
 */
export function liveAgentProfileCondition(now = new Date()) {
	return or(
		eq(schema.agentProfile.kind, "persistent"),
		and(
			eq(schema.agentProfile.kind, "ephemeral"),
			isNotNull(schema.agentProfile.agentAuthId),
			eq(schema.agentAuth.status, "active"),
			or(isNull(schema.agentAuth.expiresAt), gt(schema.agentAuth.expiresAt, now)),
		),
	);
}

/** The same rule as `liveAgentProfileCondition`, as a relational filter on `agentProfile`. */
export function liveAgentProfileFilter(now = new Date()) {
	return {
		OR: [
			{ kind: "persistent" as const },
			{
				kind: "ephemeral" as const,
				agentAuth: {
					status: "active" as const,
					OR: [{ expiresAt: { isNull: true as const } }, { expiresAt: { gt: now } }],
				},
			},
		],
	};
}

function eventAgentIds(event: AgentAuthEvent): string[] {
	if (event.type === "agent.revoked") return event.agentId ? [event.agentId] : [];
	if (event.type !== "agent.cleanup" || !Array.isArray(event.metadata?.agentIds)) return [];
	return event.metadata.agentIds.filter((id): id is string => typeof id === "string");
}

/**
 * Ephemeral profiles that took part in a swarm stay so the swarm transcript
 * remains readable; query-time filtering already hides them once the runtime
 * is gone. Every other ephemeral profile is deleted with its runtime.
 */
export async function retireProfiles(agentIds: string[], unbindPersistent: boolean): Promise<void> {
	if (agentIds.length === 0) return;

	const binding = inArray(schema.agentProfile.agentAuthId, agentIds);
	const inSwarm = sql`exists (select 1 from ${schema.swarmMember} where ${schema.swarmMember.agentProfileId} = ${schema.agentProfile.id})`;
	const activeSwarmMembershipForRetiredRuntime = sql`exists (
		select 1 from ${schema.agentProfile}
		where ${schema.agentProfile.id} = ${schema.swarmMember.agentProfileId}
			and ${schema.agentProfile.kind} = 'ephemeral'
			and ${binding}
	)`;
	const now = new Date();
	await db
		.update(schema.swarmMember)
		.set({ status: "removed", removedAt: now })
		.where(and(eq(schema.swarmMember.status, "active"), activeSwarmMembershipForRetiredRuntime));
	await db
		.delete(schema.agentProfile)
		.where(and(eq(schema.agentProfile.kind, "ephemeral"), binding, sql`not ${inSwarm}`));

	if (unbindPersistent) {
		await db
			.update(schema.agentProfile)
			.set({ agentAuthId: null, updatedAt: now })
			.where(and(eq(schema.agentProfile.kind, "persistent"), binding));
	}
}

/**
 * Mirrors Agent Auth lifecycle changes into application identities. Query-time
 * filtering remains the hard boundary because Agent Auth emits events after
 * its status update and expiry can be observed before cleanup runs.
 */
export async function applyAgentProfileLifecycle(event: AgentAuthEvent): Promise<void> {
	if (event.type === "agent.revoked") {
		await retireProfiles(eventAgentIds(event), true);
		return;
	}

	if (event.type === "agent.cleanup") {
		await retireProfiles(eventAgentIds(event), false);
		return;
	}

	if ((event.type === "host.revoked" || event.type === "host.claimed") && event.hostId) {
		const runtimes = await db
			.select({ id: schema.agentAuth.id })
			.from(schema.agentAuth)
			.where(eq(schema.agentAuth.hostId, event.hostId));
		await retireProfiles(
			runtimes.map((runtime) => runtime.id),
			true,
		);
	}
}
