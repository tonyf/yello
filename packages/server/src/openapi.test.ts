import { describe, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client }), dbPool: client };
});

import api from "@server/api";
import { API_KEY_ROUTE_SCOPES } from "@server/features/auth/api-key-scopes";

type Operation = { security?: Array<Record<string, string[]>> };

describe("OpenAPI description", () => {
	it("offers the API-key scheme, with its scope, on exactly the key-reachable operations", async () => {
		const document: { paths: Record<string, Record<string, Operation>> } = await (
			await api.request("/openapi")
		).json();

		const keyed = Object.entries(document.paths).flatMap(([path, item]) =>
			Object.entries(item).flatMap(([method, operation]) =>
				(operation.security ?? []).flatMap((requirement) =>
					requirement.apiKey
						? [[`${method.toUpperCase()} /api${path.replace(/\{(\w+)\}/g, ":$1")}`, requirement.apiKey]]
						: [],
				),
			),
		);

		expect(Object.fromEntries(keyed)).toEqual(
			Object.fromEntries([...API_KEY_ROUTE_SCOPES].map(([route, scope]) => [route, [scope]])),
		);
		// Sessions and device tokens still authenticate the same operations.
		expect(document.paths["/agents"]?.get?.security).toEqual([{ bearerAuth: [] }, { apiKey: ["agents:read"] }]);
		expect(document.paths["/api-keys"]?.get?.security).toEqual([{ bearerAuth: [] }]);
	});
});
