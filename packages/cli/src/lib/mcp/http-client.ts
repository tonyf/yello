import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
	ProtocolError,
} from "@modelcontextprotocol/server";
import {
	HOSTED_MCP_BINDING_HEADER,
	HOSTED_MCP_CAPABILITIES_HEADER,
	hostedMcpBinding,
	HostedMcpContext,
} from "@yellobook/server/hosted-mcp";
import { readApiBody } from "@yellobook/server/http-body";
import { z } from "zod";
import { YelloApi } from "@/lib/api";
import type { Capability } from "@/lib/capabilities";
import { CliError } from "@/lib/json-output";
import type { PiiDetector } from "@/lib/privacy/detect";
import { withRequestTimeout } from "@/lib/request";
import { normalizeServerUrl } from "@/lib/server-url";

export type LocalMcpConfig = { api: string; resource: string; issuer: string };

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

	return { api, resource: resource.href, issuer: issuer.href };
}

export function localMcpContextKey(context: HostedMcpContext) {
	return JSON.stringify([context.resource, context.grantId, context.agentId, context.runtimeId]);
}

/** One request token in memory. The API gateway is the backend of this exact protected resource. */
export class LocalMcpClient {
	private readonly fetchFn: typeof fetch;
	private ceiling?: HostedMcpContext;
	constructor(
		readonly config: LocalMcpConfig,
		private readonly token: string,
		private readonly signal: AbortSignal,
		fetchFn: typeof fetch = fetch,
	) {
		this.fetchFn = withRequestTimeout(fetchFn);
	}
	async context(ceiling?: HostedMcpContext) {
		this.signal.throwIfAborted();

		const response = await this.fetchFn(`${this.config.api}/api/mcp/agent/context`, {
			headers: { authorization: `Bearer ${this.token}` },
			redirect: "manual",
			signal: this.signal,
		});

		if (!response.ok)
			throw new CliError("Current owner consent is required.", "hosted_agent_grant_required", response.status);
		const current = HostedMcpContext.parse(await this.read(response));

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

		return narrowed;
	}
	api(context: HostedMcpContext, detector: PiiDetector) {
		const authorizer = async (capabilities: Capability[]) => {
			this.signal.throwIfAborted();
			const current = await this.context(context);

			if (!capabilities.every((capability) => current.scopes.includes(capability)))
				throw new CliError(
					"This call requires the owner's existing scope approval.",
					"hosted_request_scope_required",
					403,
				);

			return {
				token: this.token,
				headers: {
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

			return this.fetchFn(url, {
				...init,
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

		const headers = new Headers({
			authorization: `Bearer ${this.token}`,
			"content-type": "application/json",
			accept: "application/json",
			"Mcp-Method": method,
			[HOSTED_MCP_BINDING_HEADER]: JSON.stringify(hostedMcpBinding(context)),
			[HOSTED_MCP_CAPABILITIES_HEADER]: JSON.stringify(context.scopes),
		});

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

		if (!response.ok)
			throw new CliError("The MCP backend rejected this request.", "hosted_api_error", response.status);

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
		return z.json().parse(JSON.parse(new TextDecoder().decode(await readApiBody(response.body, this.signal))));
	}
}
