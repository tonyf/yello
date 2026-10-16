import { AGENT_CAPABILITY_NAMES } from "@server/protocol/capabilities";
import { AppendOperation } from "@server/protocol/directional";
import {
	HOSTED_MCP_BINDING_HEADER,
	HOSTED_MCP_CAPABILITIES_HEADER,
	HOSTED_MCP_SCOPES,
	HostedMcpBinding,
	HostedMcpContext,
} from "@server/protocol/hosted-mcp";
import { ApiBodyLimitError, readApiBody } from "@server/protocol/http-body";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { createHostedAgentApp } from "./hosted-api";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import {
	createHostedExchangeToken,
	createHostedLocalGatewayHandler,
	type LocalGatewayConfig,
} from "./hosted-local-auth";
import { type HostedAgentPrincipal, type RevalidateHostedPrincipal } from "./hosted-principal";
import type { HostedGrantClaims } from "./hosted-principal";

const capabilities = z.array(z.enum(AGENT_CAPABILITY_NAMES)).min(1).max(AGENT_CAPABILITY_NAMES.length);

const rpcScopes = z.array(z.enum(HOSTED_MCP_SCOPES)).max(HOSTED_MCP_SCOPES.length);

const localApiRoutes = [
	["GET", /^\/api\/profiles\/[^/]+(?:\/[^/]+)?$/],
	["POST", /^\/api\/chats$/],
	["GET", /^\/api\/chats\/[\da-f-]{36}\/delivery$/i],
	["POST", /^\/api\/chats\/[\da-f-]{36}\/delivery\/owner(?:\/check)?$/i],
	["POST", /^\/api\/chats\/[\da-f-]{36}\/messages$/i],
	["POST", /^\/api\/chats\/[\da-f-]{36}\/outbound-rules\/[\da-f-]{36}\/evaluate$/i],
	["POST", /^\/api\/swarms\/[\da-f-]{36}\/posts$/i],
	["PUT", /^\/api\/swarms\/[\da-f-]{36}\/brief$/i],
] as const;

/** Only the native calls used for local content and fenced sending; other tools use scoped RPC. */
function localApiRequestAllowed(method: string, path: string, body: Uint8Array | undefined) {
	if (!localApiRoutes.some(([verb, pattern]) => verb === method && pattern.test(path))) return false;

	if (!path.endsWith("/messages")) return true;

	try {
		const input = AppendOperation.safeParse(JSON.parse(new TextDecoder().decode(body)));

		return input.success && input.data.message !== undefined && input.data.receipt === undefined;
	} catch {
		return false;
	}
}

/** Backend of the same OAuth protected resource as the local MCP; never a token for a different API audience. */
export function createHostedAgentGateway(
	config: LocalGatewayConfig,
	rpc: (request: Request, principal: HostedAgentPrincipal, revalidate: RevalidateHostedPrincipal) => Promise<Response>,
	options: {
		resolve?: (claims: HostedGrantClaims, resource: string) => Promise<HostedAgentPrincipal | null>;
		api?: (
			request: Request,
			path: string,
			body: Uint8Array<ArrayBuffer> | undefined,
			principal: HostedAgentPrincipal,
			verified: JWTPayload,
			dispatch: () => Promise<Response>,
		) => Promise<Response>;
	} = {},
) {
	return createHostedLocalGatewayHandler(
		config,
		options.resolve ?? resolveHostedAgentPrincipal,
		async (request, _principal, revalidate, verified) => {
			const url = new URL(request.url);
			const path = url.pathname.replace(/^\/api\/mcp\/agent/, "");

			if (path === "/context" && request.method === "GET") return contextResponse(config, revalidate, verified);

			const body = await gatewayBody(request);

			if (body instanceof Response) return body;

			const current = await revalidate();

			if (!current) return Response.json({ error: "hosted_agent_grant_required" }, { status: 403 });
			const binding = HostedMcpBinding.safeParse(parseHeader(request.headers.get(HOSTED_MCP_BINDING_HEADER)));

			if (
				!binding.success ||
				binding.data.grantId !== current.grantId ||
				binding.data.agentId !== current.auth.agent.id ||
				binding.data.runtimeId !== current.auth.agentSession.agent.id
			)
				return Response.json({ error: "hosted_binding_changed" }, { status: 403 });

			request.signal.throwIfAborted();

			if (path === "/rpc" && request.method === "POST")
				return rpcRequest(request, body, config.resource, current, revalidate, rpc);

			if (!localApiRequestAllowed(request.method, path, body))
				return Response.json({ error: "hosted_native_route_unavailable" }, { status: 403 });
			const requested = capabilities.safeParse(parseHeader(request.headers.get(HOSTED_MCP_CAPABILITIES_HEADER)));

			if (!requested.success || !requested.data.every((capability) => current.consentedScopes.includes(capability)))
				return Response.json({ error: "hosted_request_scope_required" }, { status: 403 });

			const auth = narrowedPrincipal(current, requested.data).auth;

			const headers = new Headers({ "content-type": request.headers.get("content-type") ?? "application/json" });
			const target = new URL(path.slice(4) + url.search, "https://hosted-api.internal");

			const dispatch = async () =>
				createHostedAgentApp(auth).fetch(
					new Request(target, { method: request.method, headers, body, signal: request.signal }),
				);

			return options.api ? options.api(request, path, body, current, verified, dispatch) : dispatch();
		},
	);
}

function narrowedPrincipal(principal: HostedAgentPrincipal, ceiling: readonly string[]): HostedAgentPrincipal {
	const scopes = principal.consentedScopes.filter((scope) => ceiling.includes(scope));

	return {
		...principal,
		consentedScopes: scopes,
		allowEvents: principal.allowEvents && scopes.includes("yello:events"),
		auth: {
			...principal.auth,
			agentSession: {
				...principal.auth.agentSession,
				agent: {
					...principal.auth.agentSession.agent,
					capabilityGrants: principal.auth.agentSession.agent.capabilityGrants.filter((grant) =>
						scopes.includes(grant.capability),
					),
				},
			},
		},
	};
}

function parseHeader(value: string | null) {
	try {
		return value ? z.json().parse(JSON.parse(value)) : null;
	} catch {
		return null;
	}
}

async function gatewayBody(request: Request) {
	try {
		return await readApiBody(request.body, request.signal);
	} catch (error) {
		if (error instanceof ApiBodyLimitError) return Response.json({ error: "body_too_large" }, { status: 413 });
		throw error;
	}
}

async function rpcRequest(
	request: Request,
	body: Uint8Array<ArrayBuffer> | undefined,
	resource: string,
	principal: HostedAgentPrincipal,
	revalidate: RevalidateHostedPrincipal,
	rpc: (request: Request, principal: HostedAgentPrincipal, revalidate: RevalidateHostedPrincipal) => Promise<Response>,
) {
	const requested = rpcScopes.safeParse(parseHeader(request.headers.get(HOSTED_MCP_CAPABILITIES_HEADER)));

	if (!requested.success || !requested.data.every((scope) => principal.consentedScopes.includes(scope)))
		return Response.json({ error: "hosted_request_scope_required" }, { status: 403 });
	const narrowed = narrowedPrincipal(principal, requested.data);

	return rpc(
		new Request(resource, { method: "POST", headers: request.headers, body, signal: request.signal }),
		narrowed,
		async () => {
			const latest = await revalidate();

			return latest && narrowedPrincipal(latest, narrowed.consentedScopes);
		},
	);
}

async function contextResponse(
	config: LocalGatewayConfig,
	revalidate: RevalidateHostedPrincipal,
	verified: JWTPayload,
) {
	const current = await revalidate();

	if (!current) return Response.json({ error: "hosted_agent_grant_required" }, { status: 403 });

	const context = HostedMcpContext.parse({
		grantId: current.grantId,
		resource: current.resource,
		agentId: current.auth.agent.id,
		runtimeId: current.auth.agentSession.agent.id,
		scopes: current.consentedScopes.filter((scope) =>
			scope === "yello:events"
				? current.allowEvents
				: current.auth.agentSession.agent.capabilityGrants.some((grant) => grant.capability === scope),
		),
	});

	return Response.json(
		{ context, exchangeToken: await createHostedExchangeToken(config, verified, context.scopes) },
		{ headers: { "cache-control": "no-store" } },
	);
}
