import {
	getOAuthProtectedResourceMetadataUrl,
	hostHeaderValidationResponse,
	originValidationResponse,
} from "@modelcontextprotocol/server";
import type { AppEnv } from "@server/http/types";
import { HOSTED_MCP_SCOPES } from "@server/protocol/hosted-mcp";
import { ApiBodyLimitError, readApiBody } from "@server/protocol/http-body";
import { Hono } from "hono";
import { createCloudMcpTools } from "./cloud-tool-server";
import { createHostedAgentGateway } from "./hosted-agent-gateway";
import { hostedMcpConfig, type readHostedMcpConfig } from "./hosted-config";
import { startHostedEventWorker } from "./hosted-event-worker";
import { createHostedMcpTools } from "./hosted-tool-server";
import { proxyManagedMcp } from "./managed-proxy";

export function createHostedRuntime(config: NonNullable<ReturnType<typeof readHostedMcpConfig>>) {
	let endpoint: Pick<ReturnType<typeof createHostedMcpTools>, "fetch" | "events" | "close">;
	let gateway: (request: Request) => Promise<Response>;

	if (config.chatAgents) {
		if (!config.gatewayUrl || !("localGatewayKey" in config) || !config.localGatewayKey)
			throw new Error("Cloud chat agents require a managed gateway");

		const cloud = createCloudMcpTools({
			...config,
			gatewayUrl: config.gatewayUrl,
			localGatewayKey: config.localGatewayKey,
		});

		endpoint = cloud;
		gateway = cloud.gateway;
	} else {
		const fixed = createHostedMcpTools(config);
		endpoint = fixed;
		gateway = createHostedAgentGateway(config, fixed.dispatch);
	}

	const resourceMetadataPath = new URL(getOAuthProtectedResourceMetadataUrl(new URL(config.resource))).pathname;
	const allowedHosts = [new URL(config.issuer).hostname, new URL(config.resource).hostname];
	const stopping = new AbortController();

	const dispatchMcp = (request: Request) => {
		const gatewayUrl = config.gatewayUrl;

		if (gatewayUrl && !config.chatAgents) return proxyManagedMcp(request, gatewayUrl, config.resource);

		return endpoint.fetch(request);
	};

	const fetchMcp = async (original: Request) => {
		const rejected =
			hostHeaderValidationResponse(original, allowedHosts) ?? originValidationResponse(original, allowedHosts);

		if (rejected) return rejected;

		const lifetime = AbortSignal.any([original.signal, stopping.signal]);
		const deadline = AbortSignal.any([lifetime, AbortSignal.timeout(config.gatewayUrl ? 60_000 : 30_000)]);
		const dispatchCancellation = new AbortController();
		const cancelDispatch = () => dispatchCancellation.abort(deadline.reason);
		deadline.addEventListener("abort", cancelDispatch, { once: true });
		const cancelled = () => new Response("Request cancelled", { status: 408 });
		let onAbort: (() => void) | undefined;

		try {
			const body = await readApiBody(original.body, deadline);
			deadline.throwIfAborted();
			// Listening can remain open after its bounded input/auth/dispatch handshake.
			// Ordinary RPC keeps the deadline through its result, including SSE results.
			const signal = AbortSignal.any([lifetime, dispatchCancellation.signal]);

			const request = new Request(original.url, {
				method: original.method,
				headers: original.headers,
				body,
				signal,
			});

			const aborted = new Promise<Response>((resolve) => {
				onAbort = () => resolve(cancelled());
				deadline.addEventListener("abort", onAbort, { once: true });
			});

			const response = await Promise.race([dispatchMcp(request), aborted]);

			if (
				original.headers.get("mcp-method") === "subscriptions/listen" &&
				response.ok &&
				response.headers.get("content-type")?.startsWith("text/event-stream")
			)
				deadline.removeEventListener("abort", cancelDispatch);

			return response;
		} catch (error) {
			if (error instanceof ApiBodyLimitError) return new Response("Request body too large", { status: 413 });

			if (deadline.aborted) return cancelled();
			throw error;
		} finally {
			if (onAbort) deadline.removeEventListener("abort", onAbort);
		}
	};

	const routes = new Hono<AppEnv>()
		.get(resourceMetadataPath, (c) =>
			c.json({
				resource: config.resource,
				authorization_servers: [config.issuer],
				scopes_supported: HOSTED_MCP_SCOPES,
			}),
		)
		.all("/mcp", (c) => fetchMcp(c.req.raw))
		.all("/api/mcp/agent/*", (c) => gateway(c.req.raw));

	return {
		routes,
		start: () => {
			if (!endpoint.events) throw new Error("Hosted MCP requires the Events backend");

			return startHostedEventWorker(endpoint.events);
		},
		close: async () => {
			stopping.abort();
			await endpoint.close();
		},
	};
}

/** No worker starts at import. The application entrypoint owns start and shutdown. */
export const hostedRuntime = hostedMcpConfig && createHostedRuntime(hostedMcpConfig);

export const hostedRuntimeRoutes =
	hostedRuntime?.routes ?? new Hono<AppEnv>().all("/mcp", (c) => c.json({ error: "hosted_mcp_disabled" }, 503));
