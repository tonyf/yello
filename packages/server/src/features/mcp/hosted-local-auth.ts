import { createHash, hkdfSync, timingSafeEqual } from "node:crypto";
import {
	HOSTED_MCP_EXCHANGE_SCHEME,
	HOSTED_MCP_GATEWAY_KEY_HEADER,
	HOSTED_MCP_METHOD_HEADER,
} from "@server/protocol/hosted-mcp";
import { jwtVerify, SignJWT, type JWTPayload } from "jose";
import { z } from "zod";
import {
	createHostedResourceHandler,
	createHostedVerifiedRequestHandler,
	type HostedAgentPrincipal,
	type HostedGrantClaims,
	type RevalidateHostedPrincipal,
} from "./hosted-principal";

export type LocalGatewayConfig = {
	issuer: string;
	resource: string;
	jwksUrl: string;
	localGatewayKey?: string;
	events: { encryptionKey: string };
};

const exchangeType = "yello-local-exchange+jwt";

function signingKey(config: LocalGatewayConfig) {
	// The local process receives the gateway factor, never this source-only MAC key.
	return new Uint8Array(hkdfSync("sha256", config.events.encryptionKey, config.resource, exchangeType, 32));
}

export function createHostedExchangeToken(config: LocalGatewayConfig, verified: JWTPayload, scopes: string[]) {
	const payload: JWTPayload = {
		sub: verified.sub,
		client_id: verified.client_id,
		sid: verified.sid,
		mcp_grant: verified.mcp_grant,
		oauth_exp: verified.exp,
		scope: scopes.join(" "),
	};

	if (verified.mcp_binding) payload.mcp_binding = verified.mcp_binding;

	if (verified.mcp_action) {
		payload.mcp_action = verified.mcp_action;
		payload.mcp_attempt = verified.mcp_attempt;
		payload.mcp_fence = verified.mcp_fence;
	}

	if (verified.mcp_tool) {
		payload.mcp_tool = verified.mcp_tool;
		payload.mcp_content = verified.mcp_content;
	}

	return new SignJWT(payload)
		.setProtectedHeader({ alg: "HS256", typ: exchangeType })
		.setIssuer(config.issuer)
		.setAudience(config.resource)
		.setIssuedAt()
		.setExpirationTime(Math.min(verified.exp ?? 0, Math.floor(Date.now() / 1_000) + 60))
		.sign(signingKey(config));
}

/** Authenticate the trusted detector process independently; verify its client's original OAuth/DPoP once. */
export function createHostedLocalGatewayHandler(
	config: LocalGatewayConfig,
	resolve: (claims: HostedGrantClaims, resource: string) => Promise<HostedAgentPrincipal | null>,
	handle: (
		request: Request,
		principal: HostedAgentPrincipal,
		revalidate: RevalidateHostedPrincipal,
		verified: JWTPayload,
	) => Promise<Response>,
) {
	const verifiedHandler = createHostedVerifiedRequestHandler(config, resolve, handle);

	return async (request: Request) => {
		const supplied = request.headers.get(HOSTED_MCP_GATEWAY_KEY_HEADER);

		if (
			!config.localGatewayKey ||
			!supplied ||
			supplied.length > 4096 ||
			!timingSafeEqual(
				createHash("sha256").update(supplied).digest(),
				createHash("sha256").update(config.localGatewayKey).digest(),
			)
		)
			return Response.json({ error: "hosted_local_process_required" }, { status: 403 });

		const authorization = request.headers.get("authorization") ?? "";
		const exchange = authorization.match(new RegExp(`^${HOSTED_MCP_EXCHANGE_SCHEME} ([^\\s]+)$`, "i"));

		if (exchange) {
			let claims: JWTPayload;

			try {
				({ payload: claims } = await jwtVerify(exchange[1], signingKey(config), {
					issuer: config.issuer,
					audience: config.resource,
					typ: exchangeType,
					algorithms: ["HS256"],
					requiredClaims: ["iss", "aud", "sub", "iat", "exp"],
				}));
				// The private JWT gates new internal requests; an accepted listener keeps
				// the original OAuth deadline for ongoing grant/binding revalidation.
				claims.exp = z.number().int().positive().parse(claims.oauth_exp);
			} catch {
				return Response.json({ error: "hosted_exchange_required" }, { status: 401 });
			}

			return verifiedHandler(request, claims);
		}

		// A proof's htu/htm belongs to the external MCP request, not this internal GET.
		const method = request.headers.get(HOSTED_MCP_METHOD_HEADER);

		if (
			new URL(request.url).pathname !== "/api/mcp/agent/context" ||
			request.method !== "GET" ||
			!method ||
			!["GET", "POST", "DELETE"].includes(method)
		)
			return Response.json({ error: "hosted_exchange_required" }, { status: 401 });

		return createHostedResourceHandler(config, resolve, (_authRequest, principal, revalidate, verified) =>
			handle(request, principal, revalidate, verified),
		)(new Request(config.resource, { method, headers: request.headers, signal: request.signal }));
	};
}
