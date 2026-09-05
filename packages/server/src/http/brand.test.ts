import { describe, expect, it } from "vitest";
import { brandRoutes } from "./brand";

describe("shared favicon routes", () => {
	it("serves the SVG on an API host without a frontend build", async () => {
		const response = await brandRoutes.request("/favicon.svg");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/svg+xml");
		expect(await response.text()).toContain('fill="#f5e000"');
	});
	it("serves a real ICO instead of the SPA fallback", async () => {
		const response = await brandRoutes.request("/favicon.ico");
		expect(response.headers.get("content-type")).toBe("image/x-icon");
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(Array.from(bytes.slice(0, 4))).toEqual([0, 0, 1, 0]);
	});
});
