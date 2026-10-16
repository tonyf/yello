import { createHash } from "node:crypto";
import type { ServerContext } from "@modelcontextprotocol/server";
import { db, type DbTransaction } from "@server/db";
import {
	agentAuth,
	agentHost,
	agentProfile,
	mcpAgentGrant,
	mcpChatBinding,
	mcpCloudConnection,
	oauthClient,
	oauthClientResource,
	oauthConsent,
	oauthResource,
	session,
	user,
} from "@server/db/schema";
import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
import { and, count, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { buildHostedAgentPrincipal } from "./hosted-grants";
import type { HostedAgentPrincipal, HostedGrantClaims } from "./hosted-principal";
import { createManagedCloudAgent, grantManagedCloudCapabilities } from "./managed-agent";

export class CloudContextError extends Error {
	constructor(
		readonly code: string,
		readonly status: 400 | 403 | 404 | 409 | 429 = 403,
		readonly requiredScopes: readonly string[] = [],
	) {
		super(code);
	}
}

export type CloudConnectionPrincipal = {
	grantId: string;
	connectionId: string;
	resource: string;
	consentedScopes: string[];
	owner: typeof user.$inferSelect;
	claims: HostedGrantClaims;
	expiresAt: Date;
};

export type CloudAgentPrincipal = HostedAgentPrincipal & { connectionId: string; bindingId: string };

export type CloudConversationMeta = ServerContext["mcpReq"]["_meta"];

type Database = Pick<typeof db, "select">;

export async function lockCloudGrantParents(database: Database, grantId: string) {
	const [grant] = await database.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, grantId));

	if (!grant?.connectionId || !grant.provisionChatAgents || grant.profileId || grant.runtimeId) return false;
	const connectionId = grant.connectionId;

	for (const lock of [
		() => database.select({ id: user.id }).from(user).where(eq(user.id, grant.userId)).for("share"),
		() =>
			database
				.select({ id: oauthClient.clientId })
				.from(oauthClient)
				.where(eq(oauthClient.clientId, grant.clientId))
				.for("share"),
		() => database.select({ id: session.id }).from(session).where(eq(session.id, grant.sessionId)).for("share"),
		() =>
			database
				.select({ id: mcpCloudConnection.id })
				.from(mcpCloudConnection)
				.where(eq(mcpCloudConnection.id, connectionId))
				.for("share"),
	])
		if (!(await lock()).length) return false;

	return true;
}

/** The OAuth account principal has no acting profile, host, runtime, or human API privileges. */
export async function resolveCloudConnectionPrincipal(
	claims: HostedGrantClaims,
	resource: string,
	options: { database?: Database; lock?: boolean } = {},
): Promise<CloudConnectionPrincipal | null> {
	const database = options.database ?? db;

	if (options.lock && !(await lockCloudGrantParents(database, claims.mcp_grant))) return null;
	const now = new Date();

	const query = database
		.select({ grant: mcpAgentGrant, connection: mcpCloudConnection, owner: user, consent: oauthConsent })
		.from(mcpAgentGrant)
		.innerJoin(
			mcpCloudConnection,
			and(
				eq(mcpCloudConnection.id, mcpAgentGrant.connectionId),
				eq(mcpCloudConnection.userId, claims.sub),
				eq(mcpCloudConnection.clientId, claims.client_id),
				eq(mcpCloudConnection.resource, resource),
				isNull(mcpCloudConnection.revokedAt),
			),
		)
		.innerJoin(
			user,
			and(eq(user.id, claims.sub), or(isNull(user.banned), eq(user.banned, false), lte(user.banExpires, now))),
		)
		.innerJoin(session, and(eq(session.id, claims.sid), eq(session.userId, user.id), gt(session.expiresAt, now)))
		.innerJoin(
			oauthClient,
			and(
				eq(oauthClient.clientId, claims.client_id),
				or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
			),
		)
		.innerJoin(
			oauthResource,
			and(
				eq(oauthResource.identifier, resource),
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
				eq(oauthConsent.referenceId, sql`${mcpAgentGrant.id}::text`),
				eq(oauthConsent.userId, user.id),
				eq(oauthConsent.clientId, oauthClient.clientId),
			),
		)
		.where(
			and(
				eq(mcpAgentGrant.id, claims.mcp_grant),
				eq(mcpAgentGrant.userId, claims.sub),
				eq(mcpAgentGrant.clientId, claims.client_id),
				eq(mcpAgentGrant.sessionId, claims.sid),
				eq(mcpAgentGrant.resource, resource),
				eq(mcpAgentGrant.provisionChatAgents, true),
				isNull(mcpAgentGrant.profileId),
				isNull(mcpAgentGrant.runtimeId),
				isNull(mcpAgentGrant.revokedAt),
				gt(mcpAgentGrant.expiresAt, now),
			),
		)
		.limit(2);

	const rows = await (options.lock ? query.for("share") : query);
	const row = rows[0];

	if (rows.length !== 1 || !row || !row.consent.resources?.includes(resource)) return null;
	const tokenScopes = new Set(claims.scope.split(" "));

	return {
		grantId: row.grant.id,
		connectionId: row.connection.id,
		resource,
		owner: row.owner,
		claims,
		consentedScopes: row.grant.approvedScopes.filter((s) => tokenScopes.has(s) && row.consent.scopes.includes(s)),
		expiresAt: row.grant.expiresAt,
	};
}

export function requireCloudScopes(
	principal: CloudConnectionPrincipal | HostedAgentPrincipal,
	scopes: readonly string[],
) {
	if (
		!scopes.every(
			(scope) =>
				principal.consentedScopes.includes(scope) &&
				(!("auth" in principal) ||
					!AGENT_CAPABILITY_NAMES.some((capability) => capability === scope) ||
					principal.auth.agentSession.agent.capabilityGrants.some(
						(grant) => grant.capability === scope && grant.status === "active",
					)),
		)
	)
		throw new CloudContextError("hosted_request_scope_required", 403, scopes);
}

/** Background workers use a retained consent grant and the captured subscription ceiling, never a stored bearer. */
export async function storedCloudConnection(
	grantId: string,
	ceiling: readonly string[],
	options: { database?: Database; lock?: boolean } = {},
) {
	const database = options.database ?? db;
	const [grant] = await database.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, grantId));

	if (!grant?.connectionId) return null;

	return resolveCloudConnectionPrincipal(
		{
			sub: grant.userId,
			client_id: grant.clientId,
			sid: grant.sessionId,
			mcp_grant: grant.id,
			scope: ceiling.join(" "),
		},
		grant.resource,
		options,
	);
}

/** Bounded correlation within a source-owned namespace; it is never a credential. */
export function cloudConversationKey(meta: CloudConversationMeta) {
	const value = z.string().min(1).max(2048).safeParse(meta?.["openai/session"]);

	if (!value.success) throw new CloudContextError("cloud_conversation_required", 400);

	return createHash("sha256").update(value.data).digest("hex");
}

export async function cloudForegroundBinding(
	principal: CloudConnectionPrincipal,
	meta: CloudConversationMeta,
	database: Database = db,
) {
	const [binding] = await database
		.select()
		.from(mcpChatBinding)
		.where(
			and(
				eq(mcpChatBinding.connectionId, principal.connectionId),
				eq(mcpChatBinding.conversationKey, cloudConversationKey(meta)),
			),
		);

	if (!binding) throw new CloudContextError("cloud_chat_setup_required", 409);

	return binding;
}

/** Structural locks remain available after expiry/revocation so advisory jobs can terminate. */
export async function lockCloudBindingParents(database: Database, bindingId: string, connectionId: string) {
	const [snapshot] = await database
		.select({ binding: mcpChatBinding, hostId: agentAuth.hostId })
		.from(mcpChatBinding)
		.leftJoin(agentAuth, eq(agentAuth.id, mcpChatBinding.runtimeId))
		.where(and(eq(mcpChatBinding.id, bindingId), eq(mcpChatBinding.connectionId, connectionId)));

	if (!snapshot) return false;

	if (snapshot.hostId)
		await database.select({ id: agentHost.id }).from(agentHost).where(eq(agentHost.id, snapshot.hostId)).for("share");

	if (snapshot.binding.runtimeId)
		await database
			.select({ id: agentAuth.id })
			.from(agentAuth)
			.where(eq(agentAuth.id, snapshot.binding.runtimeId))
			.for("share");

	if (snapshot.binding.profileId)
		await database
			.select({ id: agentProfile.id })
			.from(agentProfile)
			.where(eq(agentProfile.id, snapshot.binding.profileId))
			.for("share");
	await database
		.select({ id: mcpChatBinding.id })
		.from(mcpChatBinding)
		.where(eq(mcpChatBinding.id, bindingId))
		.for("update");

	return true;
}

export async function resolveCloudAgent(
	principal: CloudConnectionPrincipal,
	bindingId: string,
	options: { database?: Database; lock?: boolean } = {},
): Promise<CloudAgentPrincipal> {
	const database = options.database ?? db;

	const current = await resolveCloudConnectionPrincipal(
		{ ...principal.claims, scope: principal.consentedScopes.join(" ") },
		principal.resource,
		options,
	);

	if (!current || current.connectionId !== principal.connectionId)
		throw new CloudContextError("hosted_agent_grant_required");

	if (options.lock && !(await lockCloudBindingParents(database, bindingId, current.connectionId)))
		throw new CloudContextError("cloud_chat_agent_unavailable");

	const now = new Date();

	const query = database
		.select({ binding: mcpChatBinding, profile: agentProfile, runtime: agentAuth, host: agentHost })
		.from(mcpChatBinding)
		.innerJoin(
			agentProfile,
			and(
				eq(agentProfile.id, mcpChatBinding.profileId),
				eq(agentProfile.userId, current.owner.id),
				eq(agentProfile.agentAuthId, mcpChatBinding.runtimeId),
			),
		)
		.innerJoin(
			agentAuth,
			and(
				eq(agentAuth.id, mcpChatBinding.runtimeId),
				eq(agentAuth.userId, current.owner.id),
				eq(agentAuth.mode, "delegated"),
				eq(agentAuth.status, "active"),
				or(isNull(agentAuth.expiresAt), gt(agentAuth.expiresAt, now)),
			),
		)
		.innerJoin(
			agentHost,
			and(
				eq(agentHost.id, agentAuth.hostId),
				eq(agentHost.userId, current.owner.id),
				eq(agentHost.status, "active"),
				or(isNull(agentHost.expiresAt), gt(agentHost.expiresAt, now)),
			),
		)
		.where(
			and(
				eq(mcpChatBinding.id, bindingId),
				eq(mcpChatBinding.connectionId, current.connectionId),
				isNull(mcpChatBinding.deletedAt),
			),
		);

	const [row] = await query;

	if (!row) throw new CloudContextError("cloud_chat_agent_unavailable");
	const scopes = current.consentedScopes.filter((scope) => row.binding.capabilityCeiling.includes(scope));

	const agent = await buildHostedAgentPrincipal(
		{ ...row, owner: current.owner, grant: { id: current.grantId } },
		current.resource,
		scopes,
		options,
	);

	if (!agent) throw new CloudContextError("cloud_chat_agent_unavailable");

	return { ...agent, connectionId: current.connectionId, bindingId };
}

/** Serialize owner quota and namespace/conversation creation in the provisioning transaction. */
export async function ensureCloudChatAgent(
	principal: CloudConnectionPrincipal,
	meta: CloudConversationMeta,
	name: string,
) {
	requireCloudScopes(principal, ["agents:write"]);
	const conversationKey = cloudConversationKey(meta);

	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cloud-owner:${principal.owner.id}`}, 0))`);

		const current = await resolveCloudConnectionPrincipal(principal.claims, principal.resource, {
			database: tx,
			lock: true,
		});

		if (!current || current.connectionId !== principal.connectionId)
			throw new CloudContextError("hosted_agent_grant_required");
		requireCloudScopes(current, ["agents:write"]);

		const [existing] = await tx
			.select()
			.from(mcpChatBinding)
			.where(
				and(
					eq(mcpChatBinding.connectionId, current.connectionId),
					eq(mcpChatBinding.conversationKey, conversationKey),
				),
			);

		if (existing) return resolveCloudAgent(current, existing.id, { database: tx, lock: true });

		const [connectionCount] = await tx
			.select({ value: count() })
			.from(mcpChatBinding)
			.where(eq(mcpChatBinding.connectionId, current.connectionId));

		const [ownerCount] = await tx
			.select({ value: count() })
			.from(mcpChatBinding)
			.innerJoin(mcpCloudConnection, eq(mcpCloudConnection.id, mcpChatBinding.connectionId))
			.where(eq(mcpCloudConnection.userId, current.owner.id));

		// Tombstones count toward allocation limits; retries/deletion cannot evade owner admission.
		if ((connectionCount?.value ?? 0) >= 100 || (ownerCount?.value ?? 0) >= 500)
			throw new CloudContextError("cloud_agent_capacity", 429);

		const profileId = await createManagedCloudAgent(
			tx,
			current.owner.id,
			`chat:${current.connectionId}:${conversationKey}`,
			z.string().trim().min(1).max(100).parse(name),
		);

		const [profile] = await tx.select().from(agentProfile).where(eq(agentProfile.id, profileId));

		if (!profile?.agentAuthId) throw new Error("Cloud provisioning did not create a runtime");
		await grantManagedCloudCapabilities(
			tx,
			profile.agentAuthId,
			current.owner.id,
			current.consentedScopes.filter((s) => !["profile:publish", "profile:share"].includes(s)),
		);

		const [binding] = await tx
			.insert(mcpChatBinding)
			.values({
				connectionId: current.connectionId,
				conversationKey,
				profileId,
				runtimeId: profile.agentAuthId,
				consentGrantId: current.grantId,
				capabilityCeiling: current.consentedScopes,
			})
			.returning();

		if (!binding) throw new Error("Cloud binding was not committed");

		return resolveCloudAgent(current, binding.id, { database: tx, lock: true });
	});
}

/** Explicit human consent records a connection grant without creating an agent or runtime. */
export async function approveCloudConnection(
	tx: DbTransaction,
	input: {
		authorizationKey: string;
		userId: string;
		clientId: string;
		sessionId: string;
		resource: string;
		scopes: string[];
		expiresAt: Date;
	},
) {
	if (!input.scopes.includes("agents:write")) throw new CloudContextError("cloud_provisioning_consent_required");

	const [connection] = await tx
		.insert(mcpCloudConnection)
		.values({ userId: input.userId, clientId: input.clientId, resource: input.resource })
		.onConflictDoNothing({
			target: [mcpCloudConnection.userId, mcpCloudConnection.clientId, mcpCloudConnection.resource],
		})
		.returning();

	const stored =
		connection ??
		(
			await tx
				.select()
				.from(mcpCloudConnection)
				.where(
					and(
						eq(mcpCloudConnection.userId, input.userId),
						eq(mcpCloudConnection.clientId, input.clientId),
						eq(mcpCloudConnection.resource, input.resource),
					),
				)
		)[0];

	if (!stored || stored.revokedAt) throw new CloudContextError("cloud_connection_revoked");

	const [created] = await tx
		.insert(mcpAgentGrant)
		.values({
			authorizationKey: input.authorizationKey,
			userId: input.userId,
			clientId: input.clientId,
			sessionId: input.sessionId,
			resource: input.resource,
			connectionId: stored.id,
			provisionChatAgents: true,
			approvedScopes: [...input.scopes].sort(),
			expiresAt: input.expiresAt,
		})
		.onConflictDoNothing({ target: mcpAgentGrant.authorizationKey })
		.returning();

	const prior =
		created ??
		(await tx.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.authorizationKey, input.authorizationKey)))[0];

	if (
		!prior ||
		prior.connectionId !== stored.id ||
		!prior.provisionChatAgents ||
		prior.revokedAt ||
		prior.expiresAt <= new Date() ||
		JSON.stringify(prior.approvedScopes) !== JSON.stringify([...input.scopes].sort())
	)
		throw new CloudContextError("cloud_consent_choice_immutable", 409);

	return prior;
}
