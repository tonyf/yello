import { describe, expect, test } from "vitest";
import { openApiDocument } from "@/openapi";

describe("OpenAPI contract", () => {
	test("documents representative launch surfaces with schemas and security", () => {
		const expected = {
			"/enroll": ["post"],
			"/agent-runtimes/register": ["post"],
			"/agent-runtimes/current": ["get"],
			"/chats": ["get", "post"],
			"/chats/{chatId}/messages": ["post"],
			"/webhook-endpoints": ["get", "post"],
			"/presence/sessions": ["post"],
			"/presence/query": ["post"],
		} as const;

		for (const [path, methods] of Object.entries(expected)) {
			const pathItem = openApiDocument.paths[path as keyof typeof openApiDocument.paths];
			expect(pathItem, path).toBeDefined();
			for (const method of methods) {
				const operation = pathItem[method as keyof typeof pathItem] as Record<string, unknown>;
				expect(operation.security, `${method} ${path} security`).toBeTruthy();
				expect(operation.responses, `${method} ${path} responses`).toBeTruthy();
				if (method !== "get") expect(operation.requestBody, `${method} ${path} request body`).toBeTruthy();
			}
		}
		expect(openApiDocument.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
		expect(openApiDocument.components.securitySchemes.enrollmentApiKey).toMatchObject({
			type: "apiKey",
			name: "x-api-key",
		});
		expect(openApiDocument.components.schemas.PaginatedChats).toHaveProperty("properties.pagination.$ref");
	});
});
