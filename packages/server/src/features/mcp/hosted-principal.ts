import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import type { AgentAuthType } from "@server/features/auth/middleware";
import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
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

export const HOSTED_MCP_SCOPES = [...AGENT_CAPABILITY_NAMES, "yello:events"] as const;

export function createHostedResourceHandler(
	config: { issuer: string; resource: string; jwksUrl: string },
	resolve: (claims: HostedGrantClaims, resource: string) => Promise<HostedAgentPrincipal | null>,
	handle: (request: Request, principal: HostedAgentPrincipal) => Promise<Response>,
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
		async (request, verified: JWTPayload) => {
			const claims = claimsSchema.safeParse(verified);
			const principal = claims.success ? await resolve(claims.data, config.resource) : null;

			if (!principal) return Response.json({ error: "hosted_agent_grant_required" }, { status: 403 });

			return handle(request, principal);
		},
	);
}

/** Removed only after the owner chooses and approves the hosted privacy boundary. */
export function requireHostedContentWrites(): never {
	throw new Error("hosted_content_blocked_pending_privacy_choice");
}
