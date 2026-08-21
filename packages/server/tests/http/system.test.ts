import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@server/api/index", () => ({ getOpenApiMarkdown: vi.fn(async () => "# production") }));
vi.mock("@server/db", () => ({ dbPool: vi.fn(async () => []) }));
vi.mock("@server/features/auth", () => ({
	auth: { api: { getAgentConfiguration: vi.fn(async () => ({})) } },
}));

import { createSystemRoutes, type SystemRouteDependencies } from "../../src/http/system";

describe("system routes", () => {
	let dependencies: SystemRouteDependencies;

	beforeEach(() => {
		dependencies = {
			checkDatabase: vi.fn(async () => undefined),
			getAgentConfiguration: vi.fn(async () => ({ issuer: "https://yello.test" })),
			getLlmsMarkdown: vi.fn(async () => "# Yello API"),
		};
	});

	test("reports PostgreSQL readiness without a Redis probe", async () => {
		const response = await createSystemRoutes(dependencies).request("/api/ready");
		const body = await response.json();
		expect(response.status).toBe(200);
		expect(body).toEqual({ ready: true, checks: { database: "ok" } });
		expect(Object.keys(body.checks)).toEqual(["database"]);
	});

	test("returns 503 when PostgreSQL is unreachable", async () => {
		dependencies.checkDatabase = vi.fn(async () => {
			throw new Error("offline");
		});
		const response = await createSystemRoutes(dependencies).request("/api/ready");
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ ready: false, checks: { database: "unreachable" } });
	});

	test("serves agent discovery and the memoized OpenAPI markdown dependency", async () => {
		const app = createSystemRoutes(dependencies);

		const configuration = await app.request("/.well-known/agent-configuration");
		expect(await configuration.json()).toEqual({ issuer: "https://yello.test" });
		expect(dependencies.getAgentConfiguration).toHaveBeenCalledOnce();

		const llms = await app.request("/llms.txt");
		expect(llms.headers.get("Content-Type")).toContain("text/plain");
		expect(await llms.text()).toBe("# Yello API");
		expect(dependencies.getLlmsMarkdown).toHaveBeenCalledOnce();
	});
});
