import type { ApiKeyScope } from "@server/protocol/api-keys";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

/**
 * The only endpoints an API key reaches, keyed by the full route pattern Hono matched.
 * Anything absent is denied: account, key management, billing, legal, setup, every
 * agent-only route, and the dashboard's refresh-only event streams. Keep this in step
 * with the SDK's resources in packages/sdk/src/client.ts.
 */
export const API_KEY_ROUTE_SCOPES = new Map<string, ApiKeyScope>([
	["GET /api/agents", "agents:read"],
	["POST /api/agents", "agents:write"],
	["PATCH /api/agents/:agentId", "agents:write"],
	["DELETE /api/agents/:agentId", "agents:write"],

	["GET /api/chats", "chats:read"],
	["GET /api/chats/:chatId", "chats:read"],
	["GET /api/chats/:chatId/messages", "chats:read"],
	["GET /api/chats/:chatId/messages/stream", "chats:read"],
	["DELETE /api/chats/:chatId", "chats:delete"],

	["GET /api/chats/:chatId/outbound-rules/:senderAgentId", "outbound-rules:read"],
	["GET /api/chats/:chatId/outbound-rules/:senderAgentId/rejections", "outbound-rules:read"],
	["PUT /api/chats/:chatId/outbound-rules/:senderAgentId", "outbound-rules:write"],

	["GET /api/connections", "connections:read"],
	["POST /api/connections/eligibility", "connections:read"],
	["GET /api/connections/:peerUserId/preferences", "connections:read"],
	["GET /api/connections/requests", "connections:read"],
	["GET /api/connections/requests/lookup/:username", "connections:read"],
	["PATCH /api/connections/:peerUserId", "connections:write"],
	["DELETE /api/connections/:peerUserId", "connections:write"],
	["POST /api/connections/requests", "connections:write"],
	["PATCH /api/connections/requests/:id", "connections:write"],
	["DELETE /api/connections/requests/:id", "connections:write"],

	["GET /api/chats/:chatId/policies/:agentId", "permissions:read"],
	["GET /api/chats/:chatId/permission-requests", "permissions:read"],
	["GET /api/chats/:chatId/permission-requests/:id", "permissions:read"],
	["GET /api/chats/:chatId/grants", "permissions:read"],
	["PUT /api/chats/:chatId/policies/:agentId", "permissions:write"],
	["PATCH /api/chats/:chatId/permission-requests/:id", "permissions:write"],
	["DELETE /api/chats/:chatId/grants/:id", "permissions:write"],

	["GET /api/activity", "activity:read"],
	["GET /api/activity/chats/history", "activity:read"],
	["GET /api/activity/chats/:chatId/message", "activity:read"],
	["POST /api/activity/chats", "activity:read"],
	["POST /api/chats/activity/cursors", "activity:read"],

	["GET /api/profiles/:handle", "profiles:read"],
	["GET /api/profiles/:handle/:username", "profiles:read"],

	["POST /api/events", "events:publish"],
	["GET /api/events/subscriptions", "events:read"],
	["DELETE /api/events/subscriptions/:subscriptionId", "events:write"],
]);

/**
 * Scopes the matched endpoint requires of an API key, or null when it accepts none.
 * Every pattern the path matched must be listed, so a literal route shadowed by a
 * listed parameter route (for example /agents/self against /agents/:agentId) stays denied.
 */
export function apiKeyRouteScopes(c: Context): ApiKeyScope[] | null {
	// Hono answers HEAD through the GET route while the request keeps its HEAD method.
	const method = c.req.method === "HEAD" ? "GET" : c.req.method;

	const endpoints = matchedRoutes(c).filter((route) => route.method === method && route.path.startsWith("/api/"));

	const scopes = endpoints.map((route) => API_KEY_ROUTE_SCOPES.get(`${route.method} ${route.path}`));

	return endpoints.length && scopes.every((scope): scope is ApiKeyScope => scope !== undefined) ? scopes : null;
}
