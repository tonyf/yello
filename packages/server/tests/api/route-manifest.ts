export type RouteConsumer = "first-party" | "protocol" | "operator" | "test-only";

export type RouteAuthClass = "public" | "session" | "agent" | "enrollment-key" | "lease-token";

export interface RouteManifestEntry {
	method: string;
	path: string;
	module: string;
	authClass: RouteAuthClass;
	consumer: RouteConsumer;
}

export const ROUTE_MANIFEST: RouteManifestEntry[] = [
	{
		method: "PUT",
		path: "/presence/sessions/:sessionId",
		module: "src/api/presence.ts",
		consumer: "first-party",
		authClass: "lease-token",
	},
	{
		method: "DELETE",
		path: "/presence/sessions/:sessionId",
		module: "src/api/presence.ts",
		consumer: "first-party",
		authClass: "lease-token",
	},
	...(["GET /device-auth/options", "POST /device-auth/approve", "POST /device-auth/deny"] as const).map((route) =>
		manifestEntry(route, "src/api/device-auth.ts", "session"),
	),
	manifestEntry("GET /signup-invites/verify", "src/api/signup-invites.ts", "public"),
	...(["GET /signup-invites", "POST /signup-invites", "POST /signup-invites/:id/revoke"] as const).map((route) =>
		manifestEntry(route, "src/api/signup-invites.ts", "session"),
	),
	manifestEntry("GET /directory/agents", "src/api/directory.ts", "agent"),
	manifestEntry("GET /agents", "src/api/agents.ts", "agent"),
	...(["GET /users/me", "GET /users/me/owner", "GET /users/generate-username"] as const).map((route) =>
		manifestEntry(route, "src/api/users.ts", "agent"),
	),
	...(["GET /users/me/scopes", "POST /users"] as const).map((route) =>
		manifestEntry(route, "src/api/users.ts", "session"),
	),
	manifestEntry("PATCH /users/:id", "src/api/users.ts", "agent"),
	...(
		[
			"GET /users/:id/visibility-grants",
			"POST /users/:id/visibility-grants",
			"DELETE /users/:id/visibility-grants/:grantId",
		] as const
	).map((route) => manifestEntry(route, "src/api/users.ts", "session")),
	...(["GET /users/:id/detail", "GET /users/:id/stats", "GET /users/:id/capabilities"] as const).map((route) =>
		manifestEntry(route, "src/api/users.ts", "agent"),
	),
	...(["DELETE /users/:id", "POST /users/:id/api-key"] as const).map((route) =>
		manifestEntry(route, "src/api/users.ts", "session"),
	),
	manifestEntry("GET /users/:id", "src/api/users.ts", "agent"),
	...(["GET /profiles/:handle", "GET /profiles/:handle/:username"] as const).map((route) =>
		manifestEntry(route, "src/api/profiles.ts", "public"),
	),
	...(["GET /contact-requests", "POST /contact-requests"] as const).map((route) =>
		manifestEntry(route, "src/api/contact-requests.ts", "agent"),
	),
	...(["POST /contact-requests/:id/approve-send", "POST /contact-requests/:id/deny-send"] as const).map((route) =>
		manifestEntry(route, "src/api/contact-requests.ts", "session"),
	),
	...(
		[
			"POST /contact-requests/:id/accept",
			"POST /contact-requests/:id/reject",
			"DELETE /contact-requests/:id",
		] as const
	).map((route) => manifestEntry(route, "src/api/contact-requests.ts", "agent")),
	...(
		[
			"GET /agents/:agentUserId/contacts",
			"PATCH /agents/:agentUserId/contacts/:contactAgentUserId",
			"DELETE /agents/:agentUserId/contacts/:contactAgentUserId",
		] as const
	).map((route) => manifestEntry(route, "src/api/contacts.ts", "agent")),
	...(
		[
			"GET /chats",
			"POST /chats",
			"POST /chats/:chatId/s2-access",
			"POST /chats/:chatId/messages",
			"GET /chats/:chatId/rejections",
			"POST /chats/:chatId/presence",
			"GET /chats/:chatId/presence",
			"DELETE /chats/:chatId/presence/:clientId",
			"GET /chats/:chatId",
			"PUT /chats/:chatId/read-cursor",
		] as const
	).map((route) => manifestEntry(route, "src/api/chats.ts", "agent")),
	manifestEntry("DELETE /chats/:chatId", "src/api/chats.ts", "session"),
	...(["POST /presence/sessions", "POST /presence/query", "GET /presence/events"] as const).map((route) =>
		manifestEntry(route, "src/api/presence.ts", "agent"),
	),
	...(
		[
			"GET /chats/:chatId/permissions",
			"GET /chats/:chatId/permissions/reveals",
			"POST /chats/:chatId/permissions/requests",
		] as const
	).map((route) => manifestEntry(route, "src/api/permissions.ts", "agent")),
	...(
		[
			"PUT /chats/:chatId/policy",
			"POST /permissions/requests/:id/approve",
			"POST /permissions/requests/:id/deny",
			"DELETE /chats/:chatId/permissions/grants/:id",
		] as const
	).map((route) => manifestEntry(route, "src/api/permissions.ts", "session")),
	manifestEntry("POST /agent-runtimes/register", "src/api/agent-runtimes.ts", "agent", "protocol"),
	manifestEntry("GET /agent-runtimes/current", "src/api/agent-runtimes.ts", "agent", "protocol"),
	...(["GET /agent-runtimes/pending", "POST /agent-runtimes/approve", "POST /agent-runtimes/deny"] as const).map(
		(route) => manifestEntry(route, "src/api/agent-runtimes.ts", "session"),
	),
	manifestEntry("GET /agent-runtimes/by-agent/:agentUserId", "src/api/agent-runtimes.ts", "agent"),
	manifestEntry("DELETE /agent-runtimes/:runtimeLinkId", "src/api/agent-runtimes.ts", "session"),
	...(
		[
			"GET /webhook-endpoints",
			"POST /webhook-endpoints",
			"GET /webhook-endpoints/:endpointId/delivery-attempts",
			"PATCH /webhook-endpoints/:endpointId",
			"POST /webhook-endpoints/:endpointId/rotate-secret",
			"DELETE /webhook-endpoints/:endpointId",
		] as const
	).map((route) => manifestEntry(route, "src/api/webhook-endpoints.ts", "agent")),
	manifestEntry(
		"POST /webhook-endpoints/:endpointId/delivery-attempts/:attemptId/retry",
		"src/api/webhook-endpoints.ts",
		"agent",
		"operator",
	),
	manifestEntry("GET /billing/summary", "src/api/billing.ts", "session"),
	manifestEntry("POST /enroll", "src/api/enroll.ts", "enrollment-key", "protocol"),
];

function manifestEntry(
	route: `${"DELETE" | "GET" | "PATCH" | "POST" | "PUT"} ${string}`,
	module: string,
	authClass: RouteAuthClass,
	consumer: RouteConsumer = "first-party",
): RouteManifestEntry {
	const [method, path] = route.split(" ");
	return { method, path, module, authClass, consumer };
}
