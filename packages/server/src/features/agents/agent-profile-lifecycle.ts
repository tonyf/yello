import type { AgentAuthEvent } from "@better-auth/agent-auth";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";

/** An authorized runtime binding can be used until it is revoked or expires. */
export function activeAgentRuntimeCondition(now = new Date()) {
	return and(
		eq(schema.agentAuth.status, "active"),
		or(isNull(schema.agentAuth.expiresAt), gt(schema.agentAuth.expiresAt, now)),
	);
}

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
			activeAgentRuntimeCondition(now),
		),
	);
}

function eventAgentIds(event: AgentAuthEvent): string[] {
	if (event.type === "agent.revoked") return event.agentId ? [event.agentId] : [];

	if (event.type !== "agent.cleanup" || !Array.isArray(event.metadata?.agentIds)) return [];

	return event.metadata.agentIds.flatMap((id) => {
		const parsed = z.string().safeParse(id);

		return parsed.success ? [parsed.data] : [];
	});
}

async function retireProfiles(agentIds: string[], unbindPersistent: boolean): Promise<void> {
	if (agentIds.length === 0) return;

	const binding = inArray(schema.agentProfile.agentAuthId, agentIds);
	await db.delete(schema.mcpManagedRuntime).where(inArray(schema.mcpManagedRuntime.runtimeId, agentIds));
	await db.delete(schema.agentProfile).where(and(eq(schema.agentProfile.kind, "ephemeral"), binding));

	if (unbindPersistent) {
		await db
			.update(schema.agentProfile)
			.set({ agentAuthId: null, updatedAt: new Date() })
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
