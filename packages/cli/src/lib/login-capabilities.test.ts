import { describe, expect, test } from "bun:test";
import { type AgentAuthClient, AgentAuthSDKError } from "@auth/agent";
import { errorDocument } from "@/lib/json-output";
import { preflightLoginCapabilities } from "@/lib/login-capabilities";

function fakeAuth(methods: Partial<AgentAuthClient>): AgentAuthClient {
	return methods as AgentAuthClient;
}

describe("login capability diagnostics", () => {
	test("classifies a discovery TLS failure without leaking the SDK message", async () => {
		const privateText = "private-token-from-response";
		const auth = fakeAuth({
			discoverProvider: async () => {
				throw new AgentAuthSDKError(
					"discovery_failed",
					`Could not discover provider: self signed certificate in certificate chain ${privateText}`,
					500,
				);
			},
		});

		let document: ReturnType<typeof errorDocument> | undefined;
		try {
			await preflightLoginCapabilities(auth, "https://api.example.test", ["profile:read"]);
		} catch (error) {
			document = errorDocument(error);
		}

		expect(document).toMatchObject({
			error: {
				code: "capability_discovery_failed",
				status: 500,
				details: {
					serverUrl: "https://api.example.test",
					reason: "provider discovery failed",
					causeCode: "discovery_failed",
					causeMessage: "TLS certificate verification failed because the certificate chain is not trusted.",
				},
			},
		});
		expect(JSON.stringify(document)).not.toContain(privateText);
	});

	test("does not echo an arbitrary capability-list error message or response code", async () => {
		const privateText = "sk_live_private_api_key";
		for (const unsafeCode of [privateText, 42, { secret: privateText }]) {
			const auth = fakeAuth({
				discoverProvider: async () => ({
					version: "1",
					provider_name: "Test",
					description: "Test provider",
					issuer: "https://provider.example.test",
					algorithms: ["EdDSA"],
					modes: ["delegated"],
					approval_methods: ["device_authorization"],
					endpoints: { capabilities: "/capability/list" },
				}),
				listCapabilities: async () => {
					const error = new AgentAuthSDKError("malformed", `Database response: ${privateText}`, 502);
					Object.defineProperty(error, "code", { value: unsafeCode });
					throw error;
				},
			});

			let document: ReturnType<typeof errorDocument> | undefined;
			try {
				await preflightLoginCapabilities(auth, "https://api.example.test", ["profile:read"]);
			} catch (error) {
				document = errorDocument(error);
			}

			expect(document).toMatchObject({
				error: {
					code: "capability_discovery_failed",
					status: 502,
					details: {
						reason: "capability listing failed",
						causeCode: "agent_auth_error",
						causeMessage: "Agent Auth capability listing failed.",
					},
				},
			});
			expect(JSON.stringify(document)).not.toContain(privateText);
		}
	});
});
