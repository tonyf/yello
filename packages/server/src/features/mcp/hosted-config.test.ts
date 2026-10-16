import { expect, test } from "vitest";
import { readHostedMcpConfig } from "./hosted-config";

const env = {
	YELLO_MCP_RESOURCE_URL: "https://local.test/mcp",
	BETTER_AUTH_URL: "https://api.test",
	WEB_URL: "https://web.test",
	YELLO_MCP_WEBHOOK_ENCRYPTION_KEY: "synthetic-explicit-webhook-key-at-least-32-characters",
};

test("hosted MCP is disabled without explicit opt-in and derives only configured endpoints", () => {
	expect(readHostedMcpConfig({})).toBeUndefined();
	expect(readHostedMcpConfig(env)).toMatchObject({
		resource: env.YELLO_MCP_RESOURCE_URL,
		issuer: "https://api.test/api/auth",
		jwksUrl: "https://api.test/api/auth/jwks",
		loginPage: "https://web.test/mcp/login",
		ownerApprovalPage: "https://web.test/mcp/authorize",
		consentPage: "https://web.test/mcp/authorize",
	});
});

test.each(["BETTER_AUTH_URL", "WEB_URL", "YELLO_MCP_WEBHOOK_ENCRYPTION_KEY"])("enabled MCP requires %s", (name) => {
	expect(() => readHostedMcpConfig({ ...env, [name]: undefined })).toThrow();
});

test.each([
	"http://local.test/mcp",
	"https://user:pass@local.test/mcp",
	"https://local.test/mcp?x=1",
	"https://local.test/mcp#x",
	"https://local.test/api/auth",
])("unsafe or incompatible resource %s fails before mounting", (resource) => {
	expect(() => readHostedMcpConfig({ ...env, YELLO_MCP_RESOURCE_URL: resource })).toThrow();
});

test("managed routing requires an explicit private destination and separate gateway factor", () => {
	expect(() => readHostedMcpConfig({ ...env, YELLO_MCP_GATEWAY_URL: "http://mcp.railway.internal:8080" })).toThrow();
	const managed = { ...env, YELLO_MCP_LOCAL_GATEWAY_KEY: "synthetic-managed-key-at-least-32-characters" };
	expect(
		readHostedMcpConfig({ ...managed, YELLO_MCP_GATEWAY_URL: "http://mcp.railway.internal:8080" })?.gatewayUrl,
	).toBe("http://mcp.railway.internal:8080");

	for (const url of [
		"http://attacker.test",
		"http://user:pass@mcp.railway.internal",
		"http://mcp.railway.internal/mcp",
		"http://mcp.railway.internal?token=secret",
	])
		expect(() => readHostedMcpConfig({ ...managed, YELLO_MCP_GATEWAY_URL: url })).toThrow();
});

test("host compatibility probe is explicit and restricted to its isolated environment", () => {
	const owner = "5990ec2d-314f-4c76-825e-a45b54e767d5";
	expect(readHostedMcpConfig(env)?.hostProbeOwnerId).toBeUndefined();
	expect(() => readHostedMcpConfig({ ...env, YELLO_MCP_HOST_PROBE_OWNER_ID: owner })).toThrow();
	expect(() =>
		readHostedMcpConfig({ ...env, YELLO_MCP_HOST_PROBE_OWNER_ID: owner, RAILWAY_ENVIRONMENT_NAME: "production" }),
	).toThrow();
	expect(
		readHostedMcpConfig({ ...env, YELLO_MCP_HOST_PROBE_OWNER_ID: owner, RAILWAY_ENVIRONMENT_NAME: "mcp-host-probe" }),
	).toMatchObject({ hostProbeOwnerId: owner });
});
