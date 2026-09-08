import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import type { DeliveryCursor } from "@yellobook/server/delivery-protocol";
import { FileAgentStorage } from "../src/lib/agent-storage";
import { ReceiverStore } from "../src/lib/delivery/store";
import { fixtureDeliveryStream } from "./delivery-stream-fixture";

type FixtureChat = {
	identityId: string;
	chatId: string;
	generation: string;
	messages: Array<{ id: string; content: string }>;
};
function fixtureBatches(
	cursors: Array<{ chatId: string; generation: string; position: string }>,
	sources: FixtureChat[],
	identityId: string,
) {
	return cursors.map((cursor) => {
		const chat = sources.find((chat) => chat.chatId === cursor.chatId && chat.generation === cursor.generation);
		if (!chat) throw new Error("Unexpected fixture cursor");
		return {
			source: { chatId: chat.chatId, generation: chat.generation },
			start: cursor.position,
			end: String(chat.messages.length),
			tail: String(chat.messages.length),
			messages: chat.messages.slice(Number(cursor.position)).map((message, index) => ({
				position: String(Number(cursor.position) + index),
				messageId: message.id,
				fromAgentId: "10000000-0000-4000-8000-000000000003",
				toAgentId: identityId,
				createdAt: chat.generation,
			})),
		};
	});
}

async function deliveryResponse(
	request: Request,
	path: string,
	identityId: string,
	runtimeId: string,
	chats: FixtureChat[],
	beforeDeliverySources?: () => Promise<void>,
	beforeReply?: (message: { chatId: string; content: string; clientMessageId: string }) => Promise<void>,
	readFailure?: (cursor: DeliveryCursor) => string | undefined,
	deliveryStatus?: () => number,
) {
	const identity = { identityId: identityId, runtimeId };
	const sources = chats.filter((chat) => chat.identityId === identityId);
	if (path === "/api/delivery/stream") {
		const status = deliveryStatus?.() ?? 200;
		if (status !== 200) return Response.json({ error: "Fixture delivery unavailable" }, { status });
		return fixtureDeliveryStream(
			request,
			identity,
			() =>
				fixtureBatches(
					sources.map((chat) => ({ chatId: chat.chatId, generation: chat.generation, position: "0" })),
					sources,
					identityId,
				),
			undefined,
			beforeDeliverySources,
			readFailure,
		);
	}
	const chat = sources.find((chat) => path === `/api/chats/${chat.chatId}/messages`);
	if (chat && request.method === "POST") {
		const message = (await request.json()) as { content: string; clientMessageId: string };
		await beforeReply?.({ chatId: chat.chatId, ...message });
		return Response.json({ id: message.clientMessageId });
	}
	if (chat && request.method === "GET")
		return Response.json({
			data: chat.messages.map((message, seqNum) => ({
				seqNum,
				body: JSON.stringify({
					chatId: chat.chatId,
					fromAgentId: "10000000-0000-4000-8000-000000000003",
					toAgentId: identityId,
					clientMessageId: message.id,
					content: message.content,
					contentSha256: "fixture",
					signature: { kid: "fixture", alg: "EdDSA", value: "fixture", createdAt: chat.generation },
				}),
			})),
		});
	return Response.json({ error: `Unexpected fixture request: ${path}` }, { status: 404 });
}

/** Loopback-only API with freshly generated credentials. Native tests never use a person's Yello account. */
export async function createNativeFixture(
	root: string,
	options: {
		beforeDeliverySources?: () => Promise<void>;
		deliveryStatus?: () => number;
		readFailure?: (cursor: DeliveryCursor) => string | undefined;
		beforeReply?: (message: { chatId: string; content: string; clientMessageId: string }) => Promise<void>;
	} = {},
) {
	const profiles = ["one", "two"].map((name) => ({
		id: crypto.randomUUID(),
		agentAuthId: crypto.randomUUID(),
		handle: `fixture/${name}`,
		username: name,
		kind: "ephemeral",
		name,
		description: null,
		image: null,
		visibility: "private",
		userId: "fixture-owner",
		organizationId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	}));
	const chats = profiles.map((profile) => ({
		identityId: profile.id,
		chatId: crypto.randomUUID(),
		generation: new Date().toISOString(),
		messages: [] as Array<{ id: string; content: string }>,
	}));
	const requests: Array<{ path: string; runtimeId: string; method: string }> = [];
	const revoked = new Set<string>();
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			const token = request.headers.get("authorization")?.split(" ")[1];
			let runtimeId = "";
			try {
				runtimeId = JSON.parse(Buffer.from(token?.split(".")[1] ?? "", "base64url").toString()).sub;
			} catch {
				/* An absent fixture subject is unauthorized. */
			}
			if (path === "/api/auth/agent/status") runtimeId = new URL(request.url).searchParams.get("agent_id") ?? "";
			if (path === "/api/auth/agent/revoke") {
				const input = (await request.json()) as { agent_id: string };
				requests.push({ path, runtimeId: input.agent_id, method: request.method });
				revoked.add(input.agent_id);
				return Response.json({ success: true });
			}
			requests.push({ path, runtimeId, method: request.method });
			const profile = profiles.find((profile) => profile.agentAuthId === runtimeId);
			if (!profile || revoked.has(runtimeId))
				return Response.json({ code: "auth_expired", error: "Fixture runtime is revoked" }, { status: 401 });
			if (path === "/api/auth/agent/status")
				return Response.json({
					agent_id: runtimeId,
					status: "active",
					mode: "delegated",
					agent_capability_grants: ["profile:read", "chats:list", "chats:read", "chats:send"].map(
						(capability) => ({ capability, status: "active" }),
					),
				});
			if (path === "/api/agents/self") return Response.json(profile);
			return deliveryResponse(
				request,
				path,
				profile.id,
				runtimeId,
				chats,
				options.beforeDeliverySources,
				options.beforeReply,
				options.readFailure,
				options.deliveryStatus,
			);
		},
	});
	const serverUrl = server.url.origin;
	const storage = new FileAgentStorage(join(root, "agent-auth-v2", "state.json"));
	await storage.ensureHostIdentity();
	await storage.setProviderConfig(`${serverUrl}/api/auth`, {
		version: "1",
		provider_name: "Yello",
		description: "Loopback native fixture",
		issuer: `${serverUrl}/api/auth`,
		algorithms: ["EdDSA"],
		modes: ["delegated"],
		approval_methods: ["device_authorization"],
		endpoints: { status: "/agent/status" },
	});
	for (const profile of profiles) {
		await storage.setAgentConnection(profile.agentAuthId, {
			agentId: profile.agentAuthId,
			hostId: "fixture-host",
			providerName: "Yello",
			issuer: `${serverUrl}/api/auth`,
			mode: "delegated",
			agentKeypair: await generateKeypair(),
			createdAt: Date.now(),
			capabilityGrants: ["profile:read", "chats:list", "chats:read", "chats:send"].map((capability) => ({
				capability,
				status: "active" as const,
			})),
		});
		storage.setIdentity(profile.handle, profile.agentAuthId, serverUrl, {
			profileId: profile.id,
			name: profile.name,
			kind: "ephemeral",
		});
	}
	const store = new ReceiverStore(join(root, "delivery", "receivers.sqlite"));
	return {
		root,
		profiles,
		chats,
		requests,
		serverUrl,
		storage,
		store,
		revoked,
		message: (index = 0, content = "YELLO_FIXTURE_MESSAGE") => {
			const message = { id: crypto.randomUUID(), content };
			chats[index].messages.push(message);
			return message;
		},
		close: () => {
			store.close();
			server.stop(true);
		},
	};
}
