import { describe, expect, test, vi } from "vitest";
import { normalizeOpenApi31Tuples } from "../../src/openapi-document";

vi.mock("@server/db", () => ({ db: {}, dbPool: {} }));

describe("OpenAPI document rendering", () => {
	test("upgrades legacy tuple keywords to the OpenAPI 3.1 JSON Schema dialect", () => {
		const document = {
			schema: {
				type: "array",
				items: [{ type: "string" }, { type: "number" }],
				additionalItems: false,
				minItems: 2,
			},
		};

		expect(normalizeOpenApi31Tuples(document)).toEqual({
			schema: {
				type: "array",
				prefixItems: [{ type: "string" }, { type: "number" }],
				items: false,
				minItems: 2,
			},
		});
	});

	test("memoizes the OpenAPI and Markdown documents without Scalar validation warnings", async () => {
		process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_openapi_document";
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { getOpenApiDocument, getOpenApiMarkdown } = await import("@server/api");

		const firstDocument = getOpenApiDocument();
		expect(getOpenApiDocument()).toBe(firstDocument);
		expect((await firstDocument).openapi).toBe("3.1.0");

		const firstMarkdown = getOpenApiMarkdown();
		expect(getOpenApiMarkdown()).toBe(firstMarkdown);
		expect(await firstMarkdown).toContain("# Yello API");
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	}, 10_000);
});
