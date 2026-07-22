import { describe, expect, test } from "vitest";
import { ROUTE_MANIFEST } from "./route-manifest";

process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_route_manifest";
delete process.env.YELLO_E2E_LOCAL_S2;

const { default: app } = await import("@/api");

const REAL_METHODS = new Set(["DELETE", "GET", "PATCH", "POST", "PUT"]);

function routeKey(route: { method: string; path: string }) {
	return `${route.method} ${route.path}`;
}

const applicationRoutes = app.routes.filter(
	(route) =>
		REAL_METHODS.has(route.method) &&
		route.handler.length < 2 &&
		!route.path.includes("*") &&
		route.path !== "/openapi" &&
		route.path !== "/docs" &&
		!route.path.startsWith("/auth"),
);

describe("production application route manifest", () => {
	test("matches every real non-auth application handler exactly", () => {
		const appKeys = applicationRoutes.map(routeKey);
		const manifestKeys = ROUTE_MANIFEST.map(routeKey);

		expect(new Set(appKeys).size).toBe(appKeys.length);
		expect([...new Set(appKeys)].sort()).toEqual([...new Set(manifestKeys)].sort());
	});

	test("assigns each method/path key to exactly one registering module", () => {
		const modulesByKey = new Map<string, Set<string>>();
		for (const entry of ROUTE_MANIFEST) {
			const modules = modulesByKey.get(routeKey(entry)) ?? new Set<string>();
			modules.add(entry.module);
			modulesByKey.set(routeKey(entry), modules);
		}

		expect([...modulesByKey.values()].every((modules) => modules.size === 1)).toBe(true);
		expect(modulesByKey.size).toBe(ROUTE_MANIFEST.length);
	});

	test("does not publish the local S2 message reader", () => {
		// Intentionally E2E-gated: keep the handler in chats.ts, but never add it to the production manifest.
		expect(ROUTE_MANIFEST.map(routeKey)).not.toContain("GET /chats/:chatId/messages");
	});
});
