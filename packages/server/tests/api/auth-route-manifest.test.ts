import { describe, expect, test } from "vitest";

process.env.DATABASE_URL ??= "postgresql://127.0.0.1:5432/yello_auth_route_manifest";

const [{ AUTH_ROUTE_POLICY }, { auth }] = await Promise.all([import("@/api/auth"), import("@/lib/auth")]);

type AuthApiEndpoint = {
	path?: string;
	options: { method: string | string[] };
};

function installedAuthRouteKeys() {
	return Object.values(auth.api)
		.flatMap((endpoint) => {
			const { path, options } = endpoint as AuthApiEndpoint;
			// auth.api also exposes in-process helpers with no HTTP path; only routable endpoints have policy keys.
			if (typeof path !== "string") return [];
			const configuredMethods = Array.isArray(options.method) ? options.method : [options.method];
			const methods = configuredMethods.flatMap((method) => (method === "*" ? ["GET", "POST"] : [method]));
			return methods.map((method) => `${method} ${path}`);
		})
		.sort();
}

const AGENT_ALLOW_KEYS = [
	"POST /agent/register",
	"GET /agent/session",
	"POST /agent/request-capability",
	"GET /agent/status",
	"POST /agent/introspect",
	"GET /capability/list",
	"GET /capability/describe",
	"POST /capability/execute",
	"POST /capability/batch-execute",
] as const;

describe("Better Auth exact route policy", () => {
	test("classifies every installed auth.api endpoint bidirectionally", () => {
		const installed = installedAuthRouteKeys();
		const policy = Object.keys(AUTH_ROUTE_POLICY).sort();

		expect(new Set(installed).size).toBe(installed.length);
		expect(policy).toEqual(installed);
		expect(installed).toEqual(policy);
	});

	test("gives every endpoint a nonempty rationale", () => {
		for (const [route, policy] of Object.entries(AUTH_ROUTE_POLICY)) {
			expect(policy.rationale.trim(), route).not.toBe("");
		}
	});

	test("locks the required allow and deny dispositions", () => {
		expect(AUTH_ROUTE_POLICY["GET /get-session"]?.exposure).toBe("allow");
		expect(AUTH_ROUTE_POLICY["POST /get-session"]?.exposure).toBe("deny");
		expect(AUTH_ROUTE_POLICY["POST /device/code"]?.exposure).toBe("allow");
		expect(AUTH_ROUTE_POLICY["POST /device/token"]?.exposure).toBe("allow");
		expect(AUTH_ROUTE_POLICY["POST /delete-user"]?.exposure).toBe("deny");

		for (const [route, policy] of Object.entries(AUTH_ROUTE_POLICY)) {
			if (route.includes(" /admin/")) expect(policy.exposure, route).toBe("deny");
			if (route.includes(" /organization/")) expect(policy.exposure, route).toBe("allow");
			if (route.includes(" /api-key/")) expect(policy.exposure, route).toBe("allow");
			if (route.includes(" /autumn/")) expect(policy.exposure, route).toBe("allow");
		}

		for (const route of AGENT_ALLOW_KEYS) {
			expect(AUTH_ROUTE_POLICY[route]?.exposure, route).toBe("allow");
		}
	});
});
