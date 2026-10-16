import type { DbTransaction } from "@server/db";
import { agentAuth, agentCapabilityGrant, agentHost, mcpAgentGrant, mcpChatBinding, session } from "@server/db/schema";
import { eventCapabilityCondition } from "@server/features/events/authority";
import { and, eq } from "drizzle-orm";
import {
	CloudContextError,
	lockCloudBindingParents,
	lockCloudGrantParents,
	resolveCloudAgent,
	storedCloudConnection,
} from "./cloud-connection";
import { lockHostedGrantParents, resolveHostedAgentPrincipal } from "./hosted-grants";
import type { HostedAgentPrincipal } from "./hosted-principal";

/** Structural parent locks remain available when live authority has been revoked. */
export async function lockHostedEventParents(
	tx: DbTransaction,
	grantId: string,
	bindingId?: string | null,
	exclusiveGrant = false,
) {
	if (!bindingId) return lockHostedGrantParents(tx, grantId);

	if (!(await lockCloudGrantParents(tx, grantId))) return false;

	const [grant] = await tx
		.select({ connectionId: mcpAgentGrant.connectionId })
		.from(mcpAgentGrant)
		.where(eq(mcpAgentGrant.id, grantId))
		.for(exclusiveGrant ? "update" : "share");

	return !!grant?.connectionId && lockCloudBindingParents(tx, bindingId, grant.connectionId);
}

/** Enqueue needs the retained recipient even after revocation so the worker can retire its callback. */
export async function hostedEventRecipient(
	tx: DbTransaction,
	grant: typeof mcpAgentGrant.$inferSelect,
	bindingId?: string | null,
) {
	if (!bindingId) return grant.profileId;

	if (!grant.connectionId) return null;

	const [binding] = await tx
		.select({ profileId: mcpChatBinding.profileId })
		.from(mcpChatBinding)
		.where(and(eq(mcpChatBinding.id, bindingId), eq(mcpChatBinding.connectionId, grant.connectionId)));

	return binding?.profileId ?? null;
}

/** Resolve a real delegated runtime; a connection grant never impersonates a fixed-agent grant. */
async function eventPrincipal(
	tx: DbTransaction,
	grant: typeof mcpAgentGrant.$inferSelect,
	scopes: readonly string[],
	bindingId?: string | null,
) {
	if (bindingId) {
		const connection = await storedCloudConnection(grant.id, scopes, { database: tx, lock: true });

		if (!connection) return null;

		try {
			return await resolveCloudAgent(connection, bindingId, { database: tx, lock: true });
		} catch (error) {
			if (error instanceof CloudContextError) return null;
			throw error;
		}
	}

	if (!grant.runtimeId || !grant.profileId) return null;

	return resolveHostedAgentPrincipal(
		{
			sub: grant.userId,
			client_id: grant.clientId,
			sid: grant.sessionId,
			mcp_grant: grant.id,
			scope: scopes.join(" "),
		},
		grant.resource,
		{ database: tx, lock: true },
	);
}

/** Stored callback scopes are ceilings, never bearer credentials. */
export async function hostedEventAuthority(
	tx: DbTransaction,
	grantId: string,
	scopes: readonly string[],
	exclusive = false,
	bindingId?: string | null,
) {
	if (!(await lockHostedEventParents(tx, grantId, bindingId, exclusive))) return null;

	const [grant] = await tx
		.select()
		.from(mcpAgentGrant)
		.where(eq(mcpAgentGrant.id, grantId))
		.for(exclusive ? "update" : "share");

	if (!grant) return null;
	const principal = await eventPrincipal(tx, grant, scopes, bindingId);

	if (!principal) return null;
	const expiresAt = await eventAuthorityExpiry(tx, grant, principal);

	return expiresAt ? { principal, expiresAt } : null;
}

async function eventAuthorityExpiry(
	tx: DbTransaction,
	grant: typeof mcpAgentGrant.$inferSelect,
	principal: HostedAgentPrincipal,
) {
	const runtimeId = principal.auth.agentSession.agent.id;

	const [lifetime] = await tx
		.select({
			sessionExpires: session.expiresAt,
			runtimeExpires: agentAuth.expiresAt,
			hostExpires: agentHost.expiresAt,
		})
		.from(session)
		.innerJoin(agentAuth, eq(agentAuth.id, runtimeId))
		.innerJoin(agentHost, eq(agentHost.id, agentAuth.hostId))
		.where(eq(session.id, grant.sessionId));

	if (!lifetime) return null;

	const eventGrants = await tx
		.select({ expiresAt: agentCapabilityGrant.expiresAt })
		.from(agentCapabilityGrant)
		.where(eventCapabilityCondition(runtimeId));

	if (!eventGrants.length) return null;
	const eventExpiresAt = Math.max(...eventGrants.map((entry) => entry.expiresAt?.getTime() ?? Infinity));

	const expiresAt = new Date(
		Math.min(
			grant.expiresAt.getTime(),
			lifetime.sessionExpires.getTime(),
			lifetime.runtimeExpires?.getTime() ?? Infinity,
			lifetime.hostExpires?.getTime() ?? Infinity,
			eventExpiresAt,
		),
	);

	return expiresAt > new Date() ? expiresAt : null;
}
