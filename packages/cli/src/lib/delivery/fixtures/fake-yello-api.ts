import { generateKeypair } from "@auth/agent";
import { type DeliveryStreamEvent, DeliveryStreamRequest } from "@yellobook/server/delivery-protocol";
import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { createAgentAuthClient } from "@/lib/runtime";
import { streamResponse } from "./stream-scenarios";

export async function fakeYelloApi(configDir: string, identityId: string, runtimeId: string) {
	const keypair = await generateKeypair();
	const publicKey = await crypto.subtle.importKey(
		"jwk",
		{ ...keypair.publicKey, ext: true },
		{ name: "Ed25519" },
		false,
		["verify"],
	);
	const requests: Array<{ request: DeliveryStreamRequest; runtimeId: string }> = [];
	const responses: Array<(request: DeliveryStreamRequest) => Response> = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/api/auth/agent/status")
				return Response.json({
					agent_id: runtimeId,
					status: "active",
					mode: "delegated",
					agent_capability_grants: ["chats:list", "chats:read"].map((capability) => ({
						capability,
						status: "active",
					})),
				});
			try {
				const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
				const [header, payload, signature] = token?.split(".") ?? [];
				if (!header || !payload || !signature)
					return Response.json({ error: "delivery_unauthorized" }, { status: 401 });
				z.object({ alg: z.literal("EdDSA") }).parse(JSON.parse(Buffer.from(header, "base64url").toString()));
				const { sub, exp, capabilities } = z
					.object({ sub: z.string(), exp: z.number(), capabilities: z.array(z.string()) })
					.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
				if (
					sub !== runtimeId ||
					exp * 1000 <= Date.now() ||
					!["chats:list", "chats:read"].every((capability) => capabilities.includes(capability))
				)
					return Response.json({ error: "delivery_unauthorized" }, { status: 401 });
				const valid = await crypto.subtle.verify(
					{ name: "Ed25519" },
					publicKey,
					Buffer.from(signature, "base64url"),
					Buffer.from(`${header}.${payload}`),
				);
				if (!valid) return Response.json({ error: "delivery_unauthorized" }, { status: 401 });
				const values = DeliveryStreamRequest.parse(await request.json());
				requests.push({ request: values, runtimeId });
				return (
					responses.shift()?.(values) ??
					streamResponse([{ type: "hello", identityId, runtimeId }, { type: "initialized" }])
				);
			} catch {
				return Response.json({ error: "delivery_unauthorized" }, { status: 401 });
			}
		},
	});
	const storage = new FileAgentStorage(`${configDir}/agent-auth-v2/state.json`);
	await storage.ensureHostIdentity();
	const serverUrl = server.url.origin;
	await storage.setProviderConfig(`${serverUrl}/api/auth`, {
		version: "1",
		provider_name: "Yello",
		description: "Delivery fixture",
		issuer: `${serverUrl}/api/auth`,
		algorithms: ["EdDSA"],
		modes: ["delegated"],
		approval_methods: ["device_authorization"],
		endpoints: { status: "/agent/status" },
	});
	await storage.setAgentConnection(runtimeId, {
		agentId: runtimeId,
		hostId: "fixture-host",
		providerName: "Yello",
		issuer: `${serverUrl}/api/auth`,
		mode: "delegated",
		agentKeypair: keypair,
		createdAt: Date.now(),
		capabilityGrants: ["chats:list", "chats:read"].map((capability) => ({ capability, status: "active" as const })),
	});
	return {
		serverUrl,
		storage,
		requests,
		responses,
		events(events: DeliveryStreamEvent[]) {
			responses.push(() => streamResponse(events));
		},
		async credentials(capabilities = ["chats:list", "chats:read"]) {
			const auth = createAgentAuthClient(storage, {}, serverUrl);
			try {
				return (await auth.signJwt({ agentId: runtimeId, capabilities })).token;
			} finally {
				auth.destroy();
			}
		},
		close() {
			server.stop(true);
		},
	};
}
