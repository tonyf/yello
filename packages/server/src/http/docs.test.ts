import { describe, expect, it } from "vitest";
import { getDocsResponseHeaders, rewriteDocsRequestPath } from "./docs-static";

describe("documentation static routing", () => {
	it.each([
		["/docs", "/docs/index.html"],
		["/docs/", "/docs/index.html"],
		["/docs/install", "/docs/install/index.html"],
		["/docs/install/", "/docs/install/index.html"],
		["/docs.data", "/docs.data"],
		["/api/search", "/api/search"],
		["/api/search.data", "/api/search.data"],
		["/llms.txt", "/llms.txt"],
		["/llms.mdx/docs/content.md", "/llms.mdx/docs/content.md"],
	])("maps the exported page %s to %s", (requestPath, filePath) => {
		expect(rewriteDocsRequestPath(requestPath)).toBe(filePath);
	});

	it("caches fingerprinted Vite assets immutably", () => {
		expect(getDocsResponseHeaders("/assets/app.js")).toEqual({
			"Cache-Control": "public, max-age=31536000, immutable",
		});
	});

	it("always revalidates React Router's pre-rendered HTML", () => {
		expect(getDocsResponseHeaders("/docs/index.html")).toEqual({
			"Cache-Control": "no-cache",
		});
	});

	it("serves the generated extensionless search resource as JSON", () => {
		expect(getDocsResponseHeaders("/app/build/client/api/search")).toEqual({
			"Cache-Control": "public, max-age=300",
			"Content-Type": "application/json; charset=utf-8",
		});
	});
});
