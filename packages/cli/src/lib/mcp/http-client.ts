import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
	ProtocolError,
} from "@modelcontextprotocol/server";
import {
	HOSTED_MCP_BINDING_HEADER,
	HOSTED_MCP_CAPABILITIES_HEADER,
	HOSTED_MCP_GATEWAY_KEY_HEADER,
	HOSTED_MCP_METHOD_HEADER,
	HOSTED_MCP_EXCHANGE_SCHEME,
	HostedMcpExchange,
	hostedMcpBinding,
	HostedMcpContext,
} from "@yellobook/server/hosted-mcp";
import { MCP_RESPONSE_BODY_LIMIT_BYTES, readApiBody } from "@yellobook/server/http-body";
import { z } from "zod";
import { YelloApi } from "@/lib/api";
import type { Capability } from "@/lib/capabilities";
import { CliError } from "@/lib/json-output";
import type { PiiDetector } from "@/lib/privacy/detect";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";

export type LocalMcpConfig = { api: string; resource: string; issuer: string; gatewayKey: string };

/** Deployment-provided URLs are the only possible credential destinations. */
export function localMcpConfig(input: LocalMcpConfig): LocalMcpConfig {
	const api = normalizeServerUrl(input.api);
	const resource = new URL(input.resource);
	const issuer = new URL(input.issuer);

	if (
		[new URL(api), resource, issuer].some(
			(url) => url.protocol !== "https:" || url.username || url.password || url.search || url.hash,
		)
	)
		throw new CliError(
			"Local HTTP MCP requires explicit HTTPS API, resource, and issuer URLs.",
			"invalid_mcp_config",
		);

	if (resource.href !== input.resource || issuer.href !== input.issuer)
		throw new CliError("MCP resource and issuer URLs must be canonical.", "invalid_mcp_config");

	const gatewayKey = z.string().min(32).max(4096).parse(input.gatewayKey);

	return { api, resource: resource.href, issuer: issuer.href, gatewayKey };
}

export class LocalMcpAuthError extends CliError {
	constructor(readonly response: Response) {
		super("Current owner consent is required.", "hosted_agent_grant_required", response.status);
	}
}

export function localMcpContextKey(context: HostedMcpContext) {
	return JSON.stringify([context.resource, context.grantId, context.agentId, context.runtimeId]);
}

/** One request token in memory. The API gateway is the backend of this exact protected resource. */
export class LocalMcpClient {
	private readonly fetchFn: typeof fetch;
	private ceiling?: HostedMcpContext;
	private exchangeToken?: string;
	constructor(
		readonly config: LocalMcpConfig,
		private readonly token: string,
		private readonly signal: AbortSignal,
		fetchFn: typeof fetch = fetch,
		private readonly authentication: {
			scheme: "Bearer" | "DPoP" | typeof HOSTED_MCP_EXCHANGE_SCHEME;
			proof?: string;
			method: string;
		} = {
			scheme: "Bearer",
			method: "POST",
		},
	) {
		this.fetchFn = withRequestTimeout(fetchFn);
	}
	async context(ceiling?: HostedMcpContext) {
		this.signal.throwIfAborted();

		const response = await this.fetchFn(`${this.config.api}/api/mcp/agent/context`, {
			headers: this.headers(),
			redirect: "manual",
			signal: this.signal,
		});

		if (!response.ok) throw new LocalMcpAuthError(response);
		const exchange = HostedMcpExchange.parse(await this.read(response));
		const current = exchange.context;

		if (
			current.resource !== this.config.resource ||
			[ceiling, this.ceiling].some(
				(binding) => binding && localMcpContextKey(current) !== localMcpContextKey(binding),
			)
		)
			throw new CliError("The owner-selected agent binding changed.", "hosted_binding_changed", 403);
		this.signal.throwIfAborted();

		const narrowed = {
			...current,
			scopes: current.scopes.filter(
				(scope) =>
					(!ceiling || ceiling.scopes.includes(scope)) && (!this.ceiling || this.ceiling.scopes.includes(scope)),
			),
		};

		this.ceiling = narrowed;
		this.exchangeToken = exchange.exchangeToken;

		return narrowed;
	}
	private headers() {
		const headers = new Headers({
			authorization: this.exchangeToken
				? `${HOSTED_MCP_EXCHANGE_SCHEME} ${this.exchangeToken}`
				: `${this.authentication.scheme} ${this.token}`,
			[HOSTED_MCP_GATEWAY_KEY_HEADER]: this.config.gatewayKey,
		});

		if (!this.exchangeToken) {
			headers.set(HOSTED_MCP_METHOD_HEADER, this.authentication.method);

			if (this.authentication.proof) headers.set("dpop", this.authentication.proof);
		}

		return headers;
	}
	async requireScopes(context: HostedMcpContext, capabilities: readonly Capability[]) {
		const current = await this.context(context);

		if (!capabilities.every((capability) => current.scopes.includes(capability)))
			throw new CliError(
				"This call requires the owner's existing scope approval.",
				"hosted_request_scope_required",
				403,
			);

		return current;
	}
	api(context: HostedMcpContext, detector: PiiDetector) {
		const authorizer = async (capabilities: Capability[]) => {
			await this.requireScopes(context, capabilities);

			return {
				token: "",
				headers: {
					...Object.fromEntries(this.headers()),
					[HOSTED_MCP_BINDING_HEADER]: JSON.stringify(hostedMcpBinding(context)),
					[HOSTED_MCP_CAPABILITIES_HEADER]: JSON.stringify(capabilities),
				},
			};
		};

		const gatewayFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));

			if (url.origin !== this.config.api || !url.pathname.startsWith("/api/"))
				throw new CliError("MCP backend destination changed.", "invalid_mcp_destination");
			url.pathname = `/api/mcp/agent${url.pathname}`;

			const headers = new Headers(init?.headers);
			this.headers().forEach((value, name) => headers.set(name, value));

			return this.fetchFn(url, {
				...init,
				headers,
				redirect: "manual",
				signal: AbortSignal.any([this.signal, ...(init?.signal ? [init.signal] : [])]),
			});
		};

		return new YelloApi(
			this.config.api,
			{ authorize: authorizer },
			context.agentId,
			Object.assign(gatewayFetch, { preconnect: this.fetchFn.preconnect }),
			() => this.signal.throwIfAborted(),
			detector,
		);
	}
	async rpc(
		context: HostedMcpContext,
		method: string,
		params: Record<string, z.infer<ReturnType<typeof z.json>>>,
		dispatch?: () => void,
	) {
		this.signal.throwIfAborted();
		dispatch?.();
		const id = crypto.randomUUID();

		const headers = this.headers();

		for (const [name, value] of Object.entries({
			"content-type": "application/json",
			accept: "application/json",
			"Mcp-Method": method,
			[HOSTED_MCP_BINDING_HEADER]: JSON.stringify(hostedMcpBinding(context)),
			[HOSTED_MCP_CAPABILITIES_HEADER]: JSON.stringify(context.scopes),
		}))
			headers.set(name, value);

		const name = z.string().safeParse(params.name);

		if (name.success) headers.set("Mcp-Name", name.data);

		const response = await this.fetchFn(`${this.config.api}/api/mcp/agent/rpc`, {
			method: "POST",
			redirect: "manual",
			signal: this.signal,
			headers,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id,
				method,
				params: {
					...params,
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
						[CLIENT_INFO_META_KEY]: { name: "yello-local-mcp", version: "1" },
						[CLIENT_CAPABILITIES_META_KEY]: {},
					},
				},
			}),
		});

		if (!response.ok) {
			const detail = z
				.object({ code: z.string().max(128).optional(), error: z.string().max(128).optional() })
				.safeParse(await this.read(response).catch(() => null)).data;

			throw new CliError(
				"The MCP backend rejected this request.",
				detail?.code ?? detail?.error ?? "hosted_api_error",
				response.status,
			);
		}

		const result = z
			.object({
				jsonrpc: z.literal("2.0"),
				id: z.literal(id),
				result: z.json().optional(),
				error: z.object({ code: z.number().int(), message: z.string(), data: z.json().optional() }).optional(),
			})
			.parse(await this.read(response));

		if (result.error) throw new ProtocolError(result.error.code, result.error.message, result.error.data);

		if (result.result === undefined) throw new Error("MCP backend result missing");

		return result.result;
	}
	private async read(response: Response) {
		return z
			.json()
			.parse(
				JSON.parse(
					new TextDecoder().decode(await readApiBody(response.body, this.signal, MCP_RESPONSE_BODY_LIMIT_BYTES)),
				),
			);
	}
}
