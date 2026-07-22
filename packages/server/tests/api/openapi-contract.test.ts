import { describe, expect, test } from "vitest";

type OpenApiDocument = {
	openapi: string;
	paths: Record<string, Record<string, Record<string, unknown>>>;
	components: {
		securitySchemes: Record<string, Record<string, unknown>>;
		schemas: Record<string, Record<string, unknown>>;
	};
};

function openApiPath(path: string) {
	return path.replace(/:([^/]+)/g, "{$1}");
}

describe("OpenAPI contract", () => {
	test("documents every mounted API route and detailed launch contracts", async () => {
		process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_openapi_contract";
		const { default: app } = await import("@/api");
		const response = await app.request("/openapi");
		expect(response.status).toBe(200);
		const document = (await response.json()) as OpenApiDocument;
		expect(document.openapi).toBe("3.1.0");
		expect(app.routes.some((route) => route.method === "GET" && route.path === "/agents")).toBe(true);
		expect(app.routes.some((route) => route.method === "GET" && route.path === "/users")).toBe(false);
		expect(app.routes.some((route) => route.method === "POST" && route.path === "/users")).toBe(true);

		for (const route of app.routes) {
			const method = route.method.toLowerCase();
			if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
			if (route.path === "/openapi" || route.path === "/docs") continue;
			if (route.path.startsWith("/auth") || route.path.includes("*")) continue;
			const path = openApiPath(route.path);
			expect(document.paths[path]?.[method], `${route.method} ${route.path}`).toBeDefined();
		}
		expect(Object.keys(document.paths).some((path) => path.startsWith("/auth"))).toBe(false);

		const detailed = {
			"/agents": ["get"],
			"/enroll": ["post"],
			"/agent-runtimes/register": ["post"],
			"/agent-runtimes/current": ["get"],
			"/contact-requests": ["get", "post"],
			"/contact-requests/{id}/approve-send": ["post"],
			"/contact-requests/{id}/accept": ["post"],
			"/chats": ["get", "post"],
			"/chats/{chatId}": ["get"],
			"/chats/{chatId}/messages": ["post"],
			"/webhook-endpoints": ["get", "post"],
			"/presence/sessions": ["post"],
			"/presence/query": ["post"],
		} as const;

		for (const [path, methods] of Object.entries(detailed)) {
			for (const method of methods) {
				const operation = document.paths[path]?.[method];
				expect(operation?.security, `${method} ${path} security`).toBeTruthy();
				expect(operation?.responses, `${method} ${path} responses`).toBeTruthy();
				if (method !== "get") expect(operation?.requestBody, `${method} ${path} request body`).toBeTruthy();
			}
		}
		expect(document.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
		expect(document.components.securitySchemes.enrollmentApiKey).toMatchObject({
			type: "apiKey",
			name: "x-api-key",
		});
		expect(document.components.schemas.PaginatedChats).toHaveProperty("properties.pagination.$ref");
		expect(document.paths["/agents"]?.get?.parameters).toBeTruthy();
		expect(document.paths["/agents"]?.get?.responses).toHaveProperty(
			"200.content.application/json.schema.$ref",
			"#/components/schemas/PaginatedOwnerScopeAgents",
		);
		expect(document.components.schemas.OwnerScopeAgent).toMatchObject({
			properties: {
				handle: { type: ["string", "null"] },
				canManage: { type: "boolean" },
				callerRelation: { enum: ["managed", "self", "same_owner"] },
			},
		});
		expect(document.paths["/users"]?.get).toBeUndefined();
		expect(document.paths["/users"]?.post?.requestBody).toBeTruthy();
		const directory = document.paths["/directory/agents"]?.get;
		expect(directory?.security).toEqual([{ bearerAuth: [] }]);
		expect(String(directory?.description)).toContain("Delegated runtime");
		expect(String(directory?.description)).toContain("capability-scoped agent API-key");
		expect(String(directory?.description)).toContain("Humans provide an agent they manage");
		expect(directory?.responses).toHaveProperty("200.content.application/json.schema.$ref");
		expect(directory?.responses).toHaveProperty("400");
		expect(directory?.responses).toHaveProperty("403");
		expect(directory?.parameters).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "q", schema: expect.objectContaining({ maxLength: 256 }) }),
				expect.objectContaining({ name: "cursor", schema: expect.objectContaining({ maxLength: 4096 }) }),
				expect.objectContaining({
					name: "limit",
					schema: expect.objectContaining({ minimum: 1, maximum: 100, default: 20 }),
				}),
			]),
		);
		expect(document.components.schemas.DirectoryAgent).toHaveProperty("properties.relationshipState.enum");
		expect(document.components.schemas.DirectoryAgentsResponse).toHaveProperty("required");
		expect(document.paths["/users/search"]).toBeUndefined();
		expect(document.paths["/contact-requests"]?.post?.requestBody).toBeTruthy();
		expect(document.paths["/friend-requests"]).toBeUndefined();
		expect(document.paths["/contact-requests"]?.get?.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "agentUserId" })]),
		);
		expect(document.components.schemas.ContactRequest).toHaveProperty("properties.status.enum");
		expect(document.components.schemas.ContactPolicy).toHaveProperty("required", ["version", "rules"]);
		expect(document.components.schemas.ContactPolicyInput).toHaveProperty("required", ["version"]);
		expect(document.components.schemas.CreateContactRequest).toHaveProperty("oneOf", [
			{ required: ["targetAgentUserId"] },
			{ required: ["targetAgentHandle"] },
		]);
		expect(document.components.schemas.CreatedContactRequest).toHaveProperty("oneOf");
		expect(document.components.schemas.ContactRequestListResponse).toHaveProperty("properties.scope.oneOf");
		expect(document.paths["/agents/{agentUserId}/contacts"]?.get).toMatchObject({
			security: [{ bearerAuth: [] }],
		});
		expect(document.paths["/agents/{agentUserId}/contacts/{contactAgentUserId}"]?.delete).toHaveProperty(
			"responses.200",
		);
		expect(document.components.schemas.ContactListResponse).toHaveProperty("properties.page");
		expect(document.components.schemas.ContactListItem).toHaveProperty("properties.contactId.type", "string");
		expect(document.components.schemas.ContactListItem).toHaveProperty(
			"properties.peer.oneOf.0.$ref",
			"#/components/schemas/ContactPeer",
		);
		expect(document.components.schemas.ContactPeer).toHaveProperty("properties.handle.type", "string");
		expect(document.components.schemas.ContactPeerOwner).toHaveProperty("oneOf");
		expect(document.paths["/users/{id}"]?.get?.parameters).toBeTruthy();
		expect(document.paths["/chats/{chatId}/messages"]?.get).toBeUndefined();
		expect(document.paths["/chats"]?.post?.responses).toHaveProperty("200");
		expect(document.components.schemas.ChatCreateResponse).toHaveProperty("allOf");
		expect(document.paths["/chats/{chatId}"]?.get?.responses).toHaveProperty(
			"200.content.application/json.schema.$ref",
			"#/components/schemas/ChatDetail",
		);
		expect(document.components.schemas.ChatDetail).toHaveProperty(
			"allOf.1.properties.writeEligibility.$ref",
			"#/components/schemas/ChatWriteEligibility",
		);
		expect(document.components.schemas.ChatWriteEligibility).toHaveProperty("oneOf");

		const chatCreateSchema = (
			document.paths["/chats"]?.post?.requestBody as {
				content?: { "application/json"?: { schema?: Record<string, unknown> } };
			}
		)?.content?.["application/json"]?.schema as {
			properties?: Record<string, unknown>;
			oneOf?: unknown[];
		};
		expect(Object.keys(chatCreateSchema.properties ?? {}).sort()).toEqual([
			"agentUserId",
			"peerAgentHandle",
			"peerAgentUserId",
		]);
		expect(chatCreateSchema.oneOf).toEqual([{ required: ["peerAgentUserId"] }, { required: ["peerAgentHandle"] }]);

		const chatMessageSchema = (
			document.paths["/chats/{chatId}/messages"]?.post?.requestBody as {
				content?: { "application/json"?: { schema?: { properties?: Record<string, unknown> } } };
			}
		)?.content?.["application/json"]?.schema;
		expect(chatMessageSchema?.properties).toHaveProperty("senderUserId");

		const { YELLO_AGENT_CAPABILITY_DEFS } = await import("@/lib/auth");
		const chatCreateCapability = YELLO_AGENT_CAPABILITY_DEFS.find((definition) => definition.name === "chats:create");
		expect(chatCreateCapability?.input).toMatchObject({
			type: "object",
			properties: {
				agentUserId: { type: "string" },
				peerAgentUserId: { type: "string" },
				peerAgentHandle: { type: "string" },
			},
			oneOf: [{ required: ["peerAgentUserId"] }, { required: ["peerAgentHandle"] }],
		});
		expect(chatCreateCapability?.input).not.toHaveProperty("properties.userAId");
		expect(chatCreateCapability?.input).not.toHaveProperty("properties.userBId");

		const readCursorSchema = (
			document.paths["/chats/{chatId}/read-cursor"]?.put?.requestBody as {
				content?: { "application/json"?: { schema?: { properties?: Record<string, unknown> } } };
			}
		)?.content?.["application/json"]?.schema;
		expect(readCursorSchema?.properties).toHaveProperty("readerUserId");
	}, 10_000);
});
