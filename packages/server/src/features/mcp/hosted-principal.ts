import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import type { AgentAuthType } from "@server/features/auth/middleware";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { createHostedDpopReplayStore } from "./hosted-replay";

const claimsSchema = z.object({
	sub: z.uuid(),
	client_id: z.string().min(1).max(2048),
	sid: z.uuid(),
	mcp_grant: z.uuid(),
	scope: z.string().max(4096),
});

export type HostedGrantClaims = z.infer<typeof claimsSchema>;

/** Created only after JWT verification and a fresh stored-grant lookup. Never a human auth context. */
export type HostedAgentPrincipal = {
	grantId: string;
	resource: string;
	consentedScopes: string[];
	allowEvents: boolean;
	auth: AgentAuthType;
};

export type RevalidateHostedPrincipal = () => Promise<HostedAgentPrincipal | null>;

export { HOSTED_MCP_SCOPES } from "@server/protocol/hosted-mcp";

import { HOSTED_MCP_SCOPES } from "@server/protocol/hosted-mcp";

type HostedResourceConfig = { issuer: string; resource: string; jwksUrl: string };

type ResolvePrincipal = (claims: HostedGrantClaims, resource: string) => Promise<HostedAgentPrincipal | null>;

type HandlePrincipal = (
	request: Request,
	principal: HostedAgentPrincipal,
	revalidate: RevalidateHostedPrincipal,
	verified: JWTPayload,
) => Promise<Response>;

/** Shared stored-grant checks for already cryptographically verified OAuth or private exchange claims. */
export function createHostedVerifiedRequestHandler(
	config: HostedResourceConfig,
	resolve: ResolvePrincipal,
	handle: HandlePrincipal,
) {
	return async (request: Request, verified: JWTPayload) => {
		const tokenExpiresAt = z.number().int().positive().parse(verified.exp) * 1_000;
		const claims = claimsSchema.safeParse(verified);
		const principal = claims.success ? await resolve(claims.data, config.resource) : null;

		if (!principal || tokenExpiresAt <= Date.now())
			return Response.json({ error: "hosted_agent_grant_required" }, { status: 403 });
		const scopeCeiling = principal.consentedScopes.join(" ");

		const revalidate: RevalidateHostedPrincipal = async () => {
			if (!claims.success || tokenExpiresAt <= Date.now()) return null;
			const current = await resolve({ ...claims.data, scope: scopeCeiling }, config.resource);

			if (
				!current ||
				tokenExpiresAt <= Date.now() ||
				current.grantId !== principal.grantId ||
				current.auth.agent.id !== principal.auth.agent.id ||
				current.auth.agentSession.agent.id !== principal.auth.agentSession.agent.id
			)
				return null;

			return current;
		};

		return handle(request, principal, revalidate, verified);
	};
}

export function createHostedResourceHandler(
	config: { issuer: string; resource: string; jwksUrl: string },
	resolve: ResolvePrincipal,
	handle: HandlePrincipal,
) {
	return createMcpProtectedRequestHandler(
		{
			issuer: config.issuer,
			audience: config.resource,
			jwksUrl: config.jwksUrl,
			challengeScopes: HOSTED_MCP_SCOPES,
			dpop: { replayStore: createHostedDpopReplayStore() },
			jwtVerifyOptions: {
				typ: "at+jwt",
				algorithms: ["EdDSA"],
				requiredClaims: ["iss", "aud", "sub", "iat", "exp"],
			},
		},
		createHostedVerifiedRequestHandler(config, resolve, handle),
	);
}

/** Removed only after the owner's local MCP detection path is connected and verified. */
export function requireHostedContentWrites(): never {
	throw new Error("hosted_content_requires_local_detection");
}
