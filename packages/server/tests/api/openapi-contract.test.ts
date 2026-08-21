import { describe, expect, test, vi } from "vitest";

// Route metadata only: never connects, and the real module imports "bun", which
// vitest (Node) cannot resolve.
vi.mock("@server/db", () => ({ db: {}, dbPool: {} }));

type OpenApiSchema = {
	type?: string;
	properties?: Record<string, OpenApiSchema>;
	content?: Record<string, { schema?: OpenApiSchema }>;
	$ref?: string;
};

type OpenApiOperation = {
	description?: string;
	security?: Array<Record<string, string[]>>;
	responses?: Record<string, { content?: Record<string, { schema?: OpenApiSchema }> }>;
	requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
	parameters?: unknown[];
};

type OpenApiDocument = {
	openapi: string;
	paths: Record<string, Record<string, OpenApiOperation>>;
	components: {
		securitySchemes: Record<string, Record<string, unknown>>;
	};
};

function openApiPath(path: string) {
	return path.replace(/:([^/]+)/g, "{$1}");
}

function isExcludedRoute(route: { method: string; path: string }) {
	if (!["get", "post", "put", "patch", "delete"].includes(route.method.toLowerCase())) return true;
	if (route.path === "/openapi" || route.path === "/docs") return true;
	// Better Auth owns a wildcard dispatch route; its concrete provider endpoints are runtime-defined.
	if (route.path.includes("*")) return true;
	// This route exists only for local E2E S2 tests and is not a production contract.
	if (route.path === "/chats/:chatId/messages/*") return true;
	return false;
}

const agentApiKeyOperations = new Set([
	"GET /agents",
	"GET /agents/self",
	"GET /agents/generate-username",
	"PUT /agents/:id/avatar",
	"DELETE /agents/:id/avatar",
	"PATCH /agents/:id",
	"GET /agents/:id/detail",
	"GET /agents/:id/capabilities",
	"GET /profiles",
	"GET /profiles/:handle",
	"GET /profiles/:handle/:username",
	"GET /contact-requests",
	"POST /contact-requests",
	"PATCH /contact-requests/:id",
	"DELETE /contact-requests/:id",
	"GET /contacts",
	"PATCH /contacts/:contactId",
	"DELETE /contacts/:contactId",
	"POST /presence/sessions",
	"PUT /presence/sessions/:sessionId",
	"DELETE /presence/sessions/:sessionId",
	"GET /presence/snapshots",
	"GET /presence/events",
	"GET /chats",
	"POST /chats",
	"GET /chats/:chatId/cursor",
	"GET /chats/:chatId/messages",
	"POST /chats/:chatId/messages",
	"GET /chats/:chatId/policies/:agentId",
	"GET /chats/:chatId/permission-requests",
	"POST /chats/:chatId/permission-requests",
	"PUT /chats/:chatId/permission-requests/:id",
	"GET /chats/:chatId/permission-requests/:id",
	"GET /chats/:chatId/grants",
]);

function expectedSecurity(method: string, path: string) {
	if (path === "/media/avatars/:filename") return undefined;
	if (path === "/signup-invites/verify") {
		return undefined;
	}
	if (path === "/enroll") return [{ enrollmentApiKey: [] }];
	if (agentApiKeyOperations.has(`${method} ${path}`)) {
		return [{ bearerAuth: [] }, { agentApiKey: [] }];
	}
	return [{ bearerAuth: [] }];
}

function needsJsonBody(method: string, path: string) {
	if (!["POST", "PUT", "PATCH"].includes(method)) return false;
	if (method === "PUT" && ["/users/me/avatar", "/agents/:id/avatar"].includes(path)) return false;
	if (method === "POST" && ["/signup-invites/:id/revoke"].includes(path)) {
		return false;
	}
	return true;
}

describe("OpenAPI contract", () => {
	test("documents every mounted API route with an executable contract", async () => {
		process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_openapi_contract";
		const { default: app } = await import("@server/api");
		const response = await app.request("/openapi");
		expect(response.status).toBe(200);
		const document = (await response.json()) as OpenApiDocument;
		expect(document.openapi).toBe("3.1.0");

		for (const route of app.routes) {
			if (isExcludedRoute(route)) continue;
			const method = route.method.toLowerCase();
			const path = openApiPath(route.path);
			const operation = document.paths[path]?.[method];
			expect(operation, `${route.method} ${route.path} operation`).toBeDefined();
			expect(operation?.description, `${route.method} ${route.path} description`).toBeTruthy();

			const responses = operation?.responses ?? {};
			expect(Object.keys(responses), `${route.method} ${route.path} responses`).not.toHaveLength(0);
			const successEntries = Object.entries(responses).filter(([status]) => /^2\d\d$/.test(status));
			expect(successEntries.length, `${route.method} ${route.path} success response`).toBeGreaterThan(0);
			if (route.path === "/presence/events") {
				expect(responses["200"]?.content?.["text/event-stream"]).toBeDefined();
			} else if (!successEntries.some(([status]) => status === "204")) {
				expect(
					successEntries.some(([, response]) =>
						Object.values(response.content ?? {}).some((media) => media.schema),
					),
					`${route.method} ${route.path} success schema`,
				).toBe(true);
			}

			expect(operation?.security, `${route.method} ${route.path} security`).toEqual(
				expectedSecurity(route.method, route.path),
			);
			if (needsJsonBody(route.method, route.path)) {
				expect(operation?.requestBody, `${route.method} ${route.path} request body`).toBeDefined();
				expect(operation?.requestBody?.content?.["application/json"]?.schema).toBeDefined();
			}
			if (route.method === "PUT" && ["/users/me/avatar", "/agents/:id/avatar"].includes(route.path)) {
				expect(operation?.requestBody?.content?.["multipart/form-data"]?.schema).toBeDefined();
			}
		}

		expect(document.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
		expect(document.components.securitySchemes.agentApiKey).toMatchObject({
			type: "apiKey",
			name: "x-api-key",
		});

		const contactPatch = document.paths["/contact-requests/{id}"]?.patch;
		expect(contactPatch?.requestBody).toBeTruthy();
		expect(contactPatch?.responses?.["200"]?.content?.["application/json"]?.schema).toMatchObject({
			properties: { id: { type: "string" }, status: { type: "string" } },
		});
	});
});
