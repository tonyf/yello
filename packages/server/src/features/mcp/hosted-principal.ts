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
	mcp_binding: z.uuid().optional(),
	mcp_action: z.uuid().optional(),
	mcp_attempt: z.uuid().optional(),
	mcp_fence: z.number().int().nonnegative().optional(),
	mcp_tool: z.string().max(64).optional(),
	mcp_content: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.optional(),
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

type RequestPrincipal = Pick<HostedAgentPrincipal, "grantId" | "resource" | "consentedScopes"> & {
	auth?: AgentAuthType;
	connectionId?: string;
};

type ResolvePrincipal<P extends RequestPrincipal> = (claims: HostedGrantClaims, resource: string) => Promise<P | null>;

type HandlePrincipal<P extends RequestPrincipal> = (
	request: Request,
	principal: P,
	revalidate: () => Promise<P | null>,
	verified: JWTPayload,
) => Promise<Response>;

/** Shared stored-grant checks for already cryptographically verified OAuth or private exchange claims. */
export function createHostedVerifiedRequestHandler<P extends RequestPrincipal>(
	config: HostedResourceConfig,
	resolve: ResolvePrincipal<P>,
	handle: HandlePrincipal<P>,
) {
	return async (request: Request, verified: JWTPayload) => {
		const tokenExpiresAt = z.number().int().positive().parse(verified.exp) * 1_000;
		const claims = claimsSchema.safeParse(verified);
		const principal = claims.success ? await resolve(claims.data, config.resource) : null;

		if (!principal || tokenExpiresAt <= Date.now())
			return Response.json({ error: "hosted_agent_grant_required" }, { status: 403 });
		const scopeCeiling = principal.consentedScopes.join(" ");

		const revalidate = async () => {
			if (!claims.success || tokenExpiresAt <= Date.now()) return null;
			const current = await resolve({ ...claims.data, scope: scopeCeiling }, config.resource);

			if (
				!current ||
				tokenExpiresAt <= Date.now() ||
				current.grantId !== principal.grantId ||
				current.connectionId !== principal.connectionId ||
				current.auth?.agent.id !== principal.auth?.agent.id ||
				current.auth?.agentSession.agent.id !== principal.auth?.agentSession.agent.id
			)
				return null;

			return current;
		};

		return handle(request, principal, revalidate, verified);
	};
}

export function createHostedResourceHandler<P extends RequestPrincipal>(
	config: { issuer: string; resource: string; jwksUrl: string },
	resolve: ResolvePrincipal<P>,
	handle: HandlePrincipal<P>,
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
