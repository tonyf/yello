import { createHash } from "node:crypto";
import { getOAuthProviderState } from "@better-auth/oauth-provider";
import { db } from "@server/db";
import {
	agentHost,
	mcpAgentGrant,
	oauthClient,
	oauthClientResource,
	oauthResource,
	session,
	user,
} from "@server/db/schema";
import { lockOwnedAgent } from "@server/features/agents/owned-agent-management";
import { APIError } from "better-auth/api";
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import { HOSTED_MCP_SCOPES } from "./hosted-principal";

const ownerSchema = z.object({ userId: z.uuid(), sessionId: z.uuid() });

export type HostedFlowOwner = z.infer<typeof ownerSchema>;

const scopeSchema = z.enum([...HOSTED_MCP_SCOPES, "offline_access"]);

const flowSchema = z.object({
	clientId: z.string().min(1).max(2048),
	redirectUri: z.url().max(2048),
	challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
	challengeMethod: z.literal("S256"),
	resource: z.url().max(2048),
	state: z.string().max(4096).nullable(),
	nonce: z.string().max(4096).nullable(),
	scopes: z.array(scopeSchema).min(1),
});

export type HostedOwnerFlow = z.infer<typeof flowSchema>;

/** Use only inside provider callbacks/endpoints, after its authorization or signed-query validation. */
export async function currentHostedOwnerFlow(
	resource: string,
	resolvedScopes?: readonly string[],
): Promise<HostedOwnerFlow> {
	const state = await getOAuthProviderState();

	if (!state?.query) throw new APIError("BAD_REQUEST", { code: "hosted_oauth_flow_required" });

	const query = new URLSearchParams(state.query);
	const resources = query.getAll("resource");

	if (resources.length !== 1 || resources[0] !== resource)
		throw new APIError("BAD_REQUEST", { code: "hosted_oauth_resource_required" });

	const parsed = flowSchema.safeParse({
		clientId: query.get("client_id"),
		redirectUri: query.get("redirect_uri"),
		challenge: query.get("code_challenge"),
		challengeMethod: query.get("code_challenge_method"),
		resource,
		state: query.get("state"),
		nonce: query.get("nonce"),
		scopes: query.get("scope")?.split(" ").filter(Boolean) ?? resolvedScopes,
	});

	if (!parsed.success) throw new APIError("BAD_REQUEST", { code: "hosted_oauth_flow_invalid" });

	return parsed.data;
}

/** Scope narrowing and provider re-signing retain the same immutable actor choice. */
export function hostedAuthorizationKey(owner: HostedFlowOwner, flow: HostedOwnerFlow): string {
	const { scopes: _scopes, ...binding } = flowSchema.parse(flow);

	return createHash("sha256")
		.update(JSON.stringify({ owner: ownerSchema.parse(owner), binding }))
		.digest("hex");
}

export async function findHostedOwnerSelection(
	owner: HostedFlowOwner,
	flow: HostedOwnerFlow,
	requestedScopes: readonly string[] = flow.scopes,
) {
	const scopes = z.array(scopeSchema).min(1).parse(requestedScopes);

	const [grant] = await db
		.select()
		.from(mcpAgentGrant)
		.where(
			and(
				eq(mcpAgentGrant.authorizationKey, hostedAuthorizationKey(owner, flow)),
				eq(mcpAgentGrant.userId, owner.userId),
				eq(mcpAgentGrant.sessionId, owner.sessionId),
				eq(mcpAgentGrant.clientId, flow.clientId),
				eq(mcpAgentGrant.resource, flow.resource),
				isNull(mcpAgentGrant.revokedAt),
				gt(mcpAgentGrant.expiresAt, new Date()),
			),
		);

	return grant && scopes.every((scope) => grant.approvedScopes.includes(scope)) ? grant : null;
}

/** Called only by the owner route after the existing human guard and provider signature verification. */
export async function approveHostedOwnerSelection(
	owner: HostedFlowOwner,
	flow: HostedOwnerFlow,
	profileId: string,
	approvedScopes: string[],
) {
	const scopes = z.array(scopeSchema).min(1).parse(approvedScopes);

	if (new Set(scopes).size !== scopes.length || !scopes.every((scope) => flow.scopes.includes(scope)))
		throw new APIError("BAD_REQUEST", { code: "hosted_approval_scopes_invalid" });

	return db.transaction(async (tx) => {
		const { profile, runtime } = await lockOwnedAgent(tx, z.uuid().parse(profileId), owner.userId);
		const now = new Date();

		if (
			!runtime ||
			runtime.mode !== "delegated" ||
			runtime.status !== "active" ||
			(runtime.expiresAt !== null && runtime.expiresAt <= now)
		)
			throw new APIError("FORBIDDEN", { code: "hosted_active_runtime_required" });

		const [authority] = await tx
			.select({ expiresAt: session.expiresAt })
			.from(session)
			.innerJoin(
				user,
				and(
					eq(user.id, session.userId),
					or(isNull(user.banned), eq(user.banned, false), lte(user.banExpires, now)),
				),
			)
			.innerJoin(
				agentHost,
				and(
					eq(agentHost.id, runtime.hostId),
					eq(agentHost.userId, user.id),
					eq(agentHost.status, "active"),
					or(isNull(agentHost.expiresAt), gt(agentHost.expiresAt, now)),
				),
			)
			.innerJoin(
				oauthClient,
				and(
					eq(oauthClient.clientId, flow.clientId),
					or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
				),
			)
			.innerJoin(
				oauthResource,
				and(
					eq(oauthResource.identifier, flow.resource),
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
			.where(and(eq(session.id, owner.sessionId), eq(session.userId, owner.userId), gt(session.expiresAt, now)));

		if (!authority) throw new APIError("FORBIDDEN", { code: "hosted_owner_authority_required" });

		const authorizationKey = hostedAuthorizationKey(owner, flow);

		const [created] = await tx
			.insert(mcpAgentGrant)
			.values({
				authorizationKey,
				userId: owner.userId,
				clientId: flow.clientId,
				sessionId: owner.sessionId,
				resource: flow.resource,
				profileId: profile.id,
				runtimeId: runtime.id,
				approvedScopes: [...scopes].sort(),
				expiresAt: authority.expiresAt,
			})
			.onConflictDoNothing({ target: mcpAgentGrant.authorizationKey })
			.returning();

		if (created) return created;

		const [existing] = await tx
			.select()
			.from(mcpAgentGrant)
			.where(eq(mcpAgentGrant.authorizationKey, authorizationKey));

		if (
			!existing ||
			existing.profileId !== profile.id ||
			existing.runtimeId !== runtime.id ||
			existing.revokedAt !== null ||
			existing.expiresAt <= now ||
			JSON.stringify(existing.approvedScopes) !== JSON.stringify([...scopes].sort())
		)
			throw new APIError("CONFLICT", { code: "hosted_owner_choice_immutable" });

		return existing;
	});
}
