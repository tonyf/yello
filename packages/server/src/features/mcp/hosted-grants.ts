import type { AgentSession } from "@better-auth/agent-auth";
import { db } from "@server/db";
import {
	agentAuth,
	agentCapabilityGrant,
	agentHost,
	agentProfile,
	mcpAgentGrant,
	oauthClient,
	oauthClientResource,
	oauthConsent,
	oauthResource,
	session,
	user,
} from "@server/db/schema";
import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { HostedAgentPrincipal, HostedGrantClaims } from "./hosted-principal";

const metadataSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).nullable();

/** Cascading lifecycle deletion takes parent locks first; never hold its grant while waiting for those parents. */
export async function lockHostedGrantParents(database: Pick<typeof db, "select">, grantId: string) {
	const [grant] = await database.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, grantId));

	if (!grant) return false;

	if (!grant.runtimeId || !grant.profileId) return false;
	const { runtimeId, profileId } = grant;

	const [runtime] = await database
		.select({ hostId: agentAuth.hostId })
		.from(agentAuth)
		.where(eq(agentAuth.id, grant.runtimeId));

	if (!runtime) return false;

	const parents = [
		() => database.select({ id: user.id }).from(user).where(eq(user.id, grant.userId)).for("share"),
		() =>
			database
				.select({ id: oauthClient.clientId })
				.from(oauthClient)
				.where(eq(oauthClient.clientId, grant.clientId))
				.for("share"),
		() => database.select({ id: session.id }).from(session).where(eq(session.id, grant.sessionId)).for("share"),
		() => database.select({ id: agentHost.id }).from(agentHost).where(eq(agentHost.id, runtime.hostId)).for("share"),
		() =>
			database
				.select({ id: agentAuth.id })
				.from(agentAuth)
				.where(and(eq(agentAuth.id, runtimeId), eq(agentAuth.hostId, runtime.hostId)))
				.for("share"),
		() =>
			database
				.select({ id: agentProfile.id })
				.from(agentProfile)
				.where(and(eq(agentProfile.id, profileId), eq(agentProfile.agentAuthId, runtimeId)))
				.for("share"),
	];

	for (const lock of parents) if (!(await lock()).length) return false;

	return true;
}

function isCurrentlyBanned(owner: Pick<typeof user.$inferSelect, "banned" | "banExpires">, now: Date) {
	return owner.banned && (!owner.banExpires || owner.banExpires > now);
}

/** Revalidate the complete principal on every request; never cache a resolved grant across calls. */
export async function resolveHostedAgentPrincipal(
	claims: HostedGrantClaims,
	resource: string,
	options: { database?: Pick<typeof db, "select">; lock?: boolean } = {},
): Promise<HostedAgentPrincipal | null> {
	const database = options.database ?? db;

	if (options.lock && !(await lockHostedGrantParents(database, claims.mcp_grant))) return null;
	const now = new Date();

	const bindingQuery = database
		.select({
			grant: mcpAgentGrant,
			owner: user,
			profile: agentProfile,
			runtime: agentAuth,
			host: agentHost,
			consentScopes: oauthConsent.scopes,
			consentResources: oauthConsent.resources,
		})
		.from(mcpAgentGrant)
		.innerJoin(user, eq(user.id, mcpAgentGrant.userId))
		.innerJoin(
			session,
			and(eq(session.id, mcpAgentGrant.sessionId), eq(session.userId, user.id), gt(session.expiresAt, now)),
		)
		.innerJoin(
			oauthClient,
			and(
				eq(oauthClient.clientId, mcpAgentGrant.clientId),
				or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
			),
		)
		.innerJoin(
			oauthResource,
			and(
				eq(oauthResource.identifier, mcpAgentGrant.resource),
				or(isNull(oauthResource.disabled), eq(oauthResource.disabled, false)),
			),
		)
		.innerJoin(
			oauthClientResource,
			and(
				eq(oauthClientResource.clientId, oauthClient.clientId),
				eq(oauthClientResource.resourceId, oauthResource.identifier),
			),
		)
		.innerJoin(
			oauthConsent,
			and(
				eq(oauthConsent.clientId, oauthClient.clientId),
				eq(oauthConsent.userId, user.id),
				eq(oauthConsent.referenceId, sql`${mcpAgentGrant.id}::text`),
			),
		)
		.innerJoin(
			agentProfile,
			and(
				eq(agentProfile.id, mcpAgentGrant.profileId),
				eq(agentProfile.userId, user.id),
				eq(agentProfile.agentAuthId, mcpAgentGrant.runtimeId),
			),
		)
		.innerJoin(
			agentAuth,
			and(
				eq(agentAuth.id, mcpAgentGrant.runtimeId),
				eq(agentAuth.userId, user.id),
				eq(agentAuth.mode, "delegated"),
				eq(agentAuth.status, "active"),
				or(isNull(agentAuth.expiresAt), gt(agentAuth.expiresAt, now)),
			),
		)
		.innerJoin(
			agentHost,
			and(
				eq(agentHost.id, agentAuth.hostId),
				eq(agentHost.userId, user.id),
				eq(agentHost.status, "active"),
				or(isNull(agentHost.expiresAt), gt(agentHost.expiresAt, now)),
			),
		)
		.where(
			and(
				eq(mcpAgentGrant.id, claims.mcp_grant),
				eq(mcpAgentGrant.userId, claims.sub),
				eq(mcpAgentGrant.clientId, claims.client_id),
				eq(mcpAgentGrant.sessionId, claims.sid),
				eq(mcpAgentGrant.resource, resource),
				isNull(mcpAgentGrant.revokedAt),
				gt(mcpAgentGrant.expiresAt, now),
			),
		)
		.limit(2);

	const bindings = await (options.lock ? bindingQuery.for("share") : bindingQuery);

	// The provider stores consent independently. An ambiguous binding cannot be
	// resolved by choosing whichever consent happens to be returned first.
	if (bindings.length !== 1) return null;

	const [binding] = bindings;

	if (!binding || isCurrentlyBanned(binding.owner, now) || !binding.consentResources?.includes(resource)) return null;

	const { grant, consentScopes } = binding;
	const tokenScopes = new Set(claims.scope.split(" "));

	const scopes = new Set(
		grant.approvedScopes.filter((scope) => tokenScopes.has(scope) && consentScopes.includes(scope)),
	);

	return buildHostedAgentPrincipal(binding, resource, [...scopes], options);
}

/** Shared runtime capability checks for fixed and connection-derived actors. */
export async function buildHostedAgentPrincipal(
	binding: {
		grant: { id: string };
		owner: typeof user.$inferSelect;
		profile: typeof agentProfile.$inferSelect;
		runtime: typeof agentAuth.$inferSelect;
		host: typeof agentHost.$inferSelect;
	},
	resource: string,
	approvedScopes: readonly string[],
	options: { database?: Pick<typeof db, "select">; lock?: boolean } = {},
): Promise<HostedAgentPrincipal | null> {
	const database = options.database ?? db;
	const now = new Date();
	const scopes = new Set(approvedScopes);
	const { grant, owner, profile, runtime, host } = binding;

	const grantQuery = database
		.select()
		.from(agentCapabilityGrant)
		.where(
			and(
				eq(agentCapabilityGrant.agentId, runtime.id),
				eq(agentCapabilityGrant.status, "active"),
				or(isNull(agentCapabilityGrant.expiresAt), gt(agentCapabilityGrant.expiresAt, now)),
			),
		);

	const grants = await (options.lock ? grantQuery.for("share") : grantQuery);

	const effectiveGrants = grants.filter(
		(entry) => scopes.has(entry.capability) && AGENT_CAPABILITY_NAMES.some((name) => name === entry.capability),
	);

	// The Hono capability guard does not evaluate scoped constraint arguments. Until
	// hosted calls can invoke that evaluator, omit constrained grants rather than widen them.
	const unconstrained = effectiveGrants.filter(
		(entry) => entry.constraints === null || entry.constraints === "null" || entry.constraints === "{}",
	);

	let metadata: AgentSession["agent"]["metadata"] = null;

	if (runtime.metadata !== null) {
		try {
			metadata = metadataSchema.parse(JSON.parse(runtime.metadata));
		} catch {
			return null;
		}
	}

	const agentSession: AgentSession = {
		type: "delegated",
		agentId: runtime.id,
		userId: owner.id,
		agent: {
			id: runtime.id,
			name: runtime.name,
			mode: "delegated",
			capabilityGrants: unconstrained.map((entry) => ({
				capability: entry.capability,
				constraints: null,
				grantedBy: entry.grantedBy,
				status: entry.status,
			})),
			hostId: host.id,
			createdAt: runtime.createdAt,
			activatedAt: runtime.activatedAt,
			metadata,
		},
		host: { id: host.id, userId: host.userId, status: host.status },
		user: owner,
	};

	return {
		grantId: grant.id,
		resource,
		consentedScopes: [...scopes],
		allowEvents: scopes.has("yello:events"),
		auth: { user: owner, agent: profile, agentSession, activeOrganizationId: null },
	};
}
