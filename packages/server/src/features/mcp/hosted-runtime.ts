import {
	getOAuthProtectedResourceMetadataUrl,
	hostHeaderValidationResponse,
	originValidationResponse,
} from "@modelcontextprotocol/server";
import type { AppEnv } from "@server/http/types";
import { HOSTED_MCP_SCOPES } from "@server/protocol/hosted-mcp";
import { Hono } from "hono";
import { createHostedAgentGateway } from "./hosted-agent-gateway";
import { hostedMcpConfig, type readHostedMcpConfig } from "./hosted-config";
import { startHostedEventWorker } from "./hosted-event-worker";
import { createHostedMcpTools } from "./hosted-tool-server";

export function createHostedRuntime(config: NonNullable<ReturnType<typeof readHostedMcpConfig>>) {
	const endpoint = createHostedMcpTools(config);
	const gateway = createHostedAgentGateway(config, endpoint.dispatch);
	const resourceMetadataPath = new URL(getOAuthProtectedResourceMetadataUrl(new URL(config.resource))).pathname;
	const allowedHosts = [new URL(config.issuer).hostname, new URL(config.resource).hostname];

	const routes = new Hono<AppEnv>()
		.get(resourceMetadataPath, (c) =>
			c.json({
				resource: config.resource,
				authorization_servers: [config.issuer],
				scopes_supported: HOSTED_MCP_SCOPES,
			}),
		)
		.all(
			"/mcp",
			(c) =>
				hostHeaderValidationResponse(c.req.raw, allowedHosts) ??
				originValidationResponse(c.req.raw, allowedHosts) ??
				endpoint.fetch(c.req.raw),
		)
		.all("/api/mcp/agent/*", (c) => gateway(c.req.raw));

	return {
		routes,
		start: () => {
			if (!endpoint.events) throw new Error("Hosted MCP requires the Events backend");

			return startHostedEventWorker(endpoint.events);
		},
		close: endpoint.close,
	};
}

/** No worker starts at import. The application entrypoint owns start and shutdown. */
export const hostedRuntime = hostedMcpConfig && createHostedRuntime(hostedMcpConfig);

export const hostedRuntimeRoutes = hostedRuntime?.routes ?? new Hono<AppEnv>();
