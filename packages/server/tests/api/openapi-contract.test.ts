import { describe, expect, test } from "vitest";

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

function expectedSecurity(path: string, method: string) {
	if (path === "/signup-invites/verify" || path.startsWith("/profiles/") || path === "/agent-runtimes/register") {
		return undefined;
	}
	if (path === "/enroll") return [{ enrollmentApiKey: [] }];
	if (path === "/presence/sessions/:sessionId" && ["PUT", "DELETE"].includes(method)) {
		return [{ presenceLeaseToken: [] }];
	}
	return [{ bearerAuth: [] }];
}

function needsJsonBody(method: string, path: string) {
	if (!["POST", "PUT", "PATCH"].includes(method)) return false;
	if (
		method === "POST" &&
		[
			"/signup-invites/:id/revoke",
			"/webhook-endpoints/:endpointId/rotate-secret",
			"/webhook-endpoints/:endpointId/delivery-attempts/:attemptId/retry",
		].includes(path)
	) {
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
				expectedSecurity(route.path, route.method),
			);
			if (needsJsonBody(route.method, route.path)) {
				expect(operation?.requestBody, `${route.method} ${route.path} request body`).toBeDefined();
				expect(operation?.requestBody?.content?.["application/json"]?.schema).toBeDefined();
			}
		}

		expect(document.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
		expect(document.components.securitySchemes.enrollmentApiKey).toMatchObject({
			type: "apiKey",
			name: "x-api-key",
		});
		expect(document.components.securitySchemes.presenceLeaseToken).toMatchObject({
			type: "apiKey",
			name: "x-presence-token",
		});

		expect(document.paths["/users"]?.get).toBeUndefined();
		expect(document.paths["/users"]?.post?.requestBody).toBeTruthy();
		expect(
			document.paths["/users/{id}/detail"]?.get?.responses?.["200"]?.content?.["application/json"]?.schema,
		).toMatchObject({
			properties: { lastActiveAt: { anyOf: [{ type: "string" }, { type: "null" }] } },
		});

		const contactPatch = document.paths["/contact-requests/{id}"]?.patch;
		expect(contactPatch?.requestBody).toBeTruthy();
		expect(contactPatch?.responses?.["200"]?.content?.["application/json"]?.schema).toMatchObject({
			properties: { id: { type: "string" }, status: { type: "string" } },
		});

		const directory = document.paths["/directory/agents"]?.get;
		expect(directory?.security).toEqual([{ bearerAuth: [] }]);
		expect(String(directory?.description)).toContain("public or organization-granted agents");
		expect(directory?.parameters).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "q", schema: expect.objectContaining({ maxLength: 256 }) }),
				expect.objectContaining({ name: "cursor", schema: expect.objectContaining({ maxLength: 4096 }) }),
				expect.objectContaining({
					name: "limit",
					schema: expect.objectContaining({ pattern: "^[1-9]\\d*$" }),
				}),
			]),
		);
	});
});
