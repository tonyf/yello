import { cimd } from "@better-auth/cimd";
import { createMcpProtectedRequestHandler, mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { jwt } from "better-auth/plugins";
import { expect, test } from "vitest";

const resource = "https://yello.test/mcp";

function fixture() {
	const provider = mcp({
		resource,
		loginPage: "/login",
		consentPage: "/mcp/consent",
		scopes: ["yello:read", "yello:events"],
		grantTypes: ["authorization_code", "refresh_token"],
	});

	const models = ["user", "session", "account", "verification", "jwks", ...Object.keys(provider.schema ?? {})];

	return betterAuth({
		baseURL: "https://auth.test",
		secret: "synthetic-oauth-fixture-secret-at-least-32-characters",
		database: memoryAdapter(Object.fromEntries(models.map((model) => [model, []]))),
		disabledPaths: ["/token"],
		plugins: [
			jwt(),
			provider,
			cimd({
				metadataProfile: "mcp-2026-07-28",
				fetchClientMetadataResource: async () => {
					throw new Error("This discovery test must not fetch remote client metadata");
				},
			}),
		],
	});
}

test("compatible OAuth plugins expose audience-bound discovery, S256, and CIMD without DCR", async () => {
	const auth = fixture();
	const protectedResponse = await auth.handler(new Request("https://auth.test/.well-known/oauth-protected-resource"));
	expect(protectedResponse.status).toBe(200);
	expect(await protectedResponse.json()).toMatchObject({
		resource,
		authorization_servers: ["https://auth.test/api/auth"],
		bearer_methods_supported: ["header"],
		scopes_supported: ["yello:read", "yello:events"],
	});

	const response = await auth.handler(
		new Request("https://auth.test/.well-known/oauth-authorization-server/api/auth"),
	);

	expect(response.status).toBe(200);
	const metadata = await response.json();

	expect(metadata).toMatchObject({
		issuer: "https://auth.test/api/auth",
		code_challenge_methods_supported: ["S256"],
		client_id_metadata_document_supported: true,
	});
	expect(metadata.registration_endpoint).toBeUndefined();
	expect(metadata.grant_types_supported).not.toContain("client_credentials");
});

test("resource middleware rejects unauthenticated tools with an OAuth discovery challenge", async () => {
	let invoked = false;

	const handler = createMcpProtectedRequestHandler(
		{ issuer: "https://auth.test/api/auth", audience: resource, requiredScopes: ["yello:read"] },
		async () => {
			invoked = true;

			return Response.json({ unexpected: true });
		},
	);

	const response = await handler(new Request(resource, { method: "POST" }));

	expect(response.status).toBe(401);
	expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource");
	expect(invoked).toBe(false);
});
