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
