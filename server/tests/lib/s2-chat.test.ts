import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
	appendChatMessage,
	buildS2AppendPayload,
	deleteS2ChatStream,
	getChatMessageSigningPayload,
	getChatMessageVerificationJwk,
	getS2ChatStreamName,
	issueS2ChatAccessToken,
	signChatMessage,
} from "@/lib/s2-chat";

let privateJwk: JsonWebKey;

function base64UrlDecode(value: string) {
	const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
	return Buffer.from(padded, "base64");
}

beforeAll(async () => {
	const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
	privateJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
	(privateJwk as JsonWebKey & { kid?: string }).kid = "test-chat-key";
});

beforeEach(() => {
	process.env.S2_BASIN = "test-basin";
	process.env.S2_ACCESS_TOKEN = "service-token";
	process.env.S2_ACCOUNT_ENDPOINT = "https://account.example";
	process.env.S2_BASIN_ENDPOINT = "https://basin.example";
	process.env.S2_CHAT_TOKEN_TTL_SECONDS = "300";
	process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK = JSON.stringify(privateJwk);
});

describe("getS2ChatStreamName", () => {
	test("uses the deterministic org/chat stream path", () => {
		expect(getS2ChatStreamName("org-1", "chat-1")).toBe("orgs/org-1/chats/chat-1");
	});
});

describe("issueS2ChatAccessToken", () => {
	test("issues an exact-stream read token with a bounded expiry", async () => {
		const calls: { url: string; body: Record<string, unknown> }[] = [];
		const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({
				url: String(input),
				body: JSON.parse(String(init?.body)) as Record<string, unknown>,
			});
			return new Response(JSON.stringify({ access_token: "issued-token" }), { status: 201 });
		};

		const result = await issueS2ChatAccessToken({
			organizationId: "org-1",
			chatId: "chat-1",
			mode: "read",
			now: new Date("2026-04-18T12:00:00.000Z"),
			fetchFn: fetchFn as unknown as typeof fetch,
		});

		expect(result).toMatchObject({
			basin: "test-basin",
			endpoint: "https://basin.example",
			stream: "orgs/org-1/chats/chat-1",
			accessToken: "issued-token",
			expiresAt: "2026-04-18T12:05:00.000Z",
			mode: "read",
		});
		expect(calls[0]?.url).toBe("https://account.example/v1/access-tokens");
		expect(calls[0]?.body).toMatchObject({
			expires_at: "2026-04-18T12:05:00.000Z",
			scope: {
				basins: { exact: "test-basin" },
				streams: { exact: "orgs/org-1/chats/chat-1" },
				op_groups: {
					account: { read: false, write: false },
					basin: { read: false, write: false },
					stream: { read: true, write: false },
				},
			},
		});
	});

	test("issues read-write scope only when requested", async () => {
		const calls: { body: Record<string, unknown> }[] = [];
		const fetchFn = async (_input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ body: JSON.parse(String(init?.body)) as Record<string, unknown> });
			return new Response(JSON.stringify({ access_token: "issued-token" }), { status: 201 });
		};

		await issueS2ChatAccessToken({
			organizationId: "org-1",
			chatId: "chat-1",
			mode: "read-write",
			now: new Date("2026-04-18T12:00:00.000Z"),
			fetchFn: fetchFn as unknown as typeof fetch,
		});

		expect(calls[0]?.body).toMatchObject({
			scope: {
				op_groups: {
					stream: { read: true, write: true },
				},
			},
		});
	});
});

describe("deleteS2ChatStream", () => {
	test("deletes the exact deterministic chat stream", async () => {
		const calls: { url: string; method?: string; authorization?: string }[] = [];
		const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({
				url: String(input),
				method: init?.method,
				authorization: new Headers(init?.headers).get("Authorization") ?? undefined,
			});
			return new Response(null, { status: 202 });
		};

		const result = await deleteS2ChatStream({
			organizationId: "org-1",
			chatId: "chat-1",
			fetchFn: fetchFn as unknown as typeof fetch,
		});

		expect(result).toEqual({
			stream: "orgs/org-1/chats/chat-1",
			deleted: true,
		});
		expect(calls).toEqual([
			{
				url: "https://basin.example/v1/streams/orgs%2Forg-1%2Fchats%2Fchat-1",
				method: "DELETE",
				authorization: "Bearer service-token",
			},
		]);
	});

	test("treats a missing S2 stream as already deleted", async () => {
		const fetchFn = async () => new Response(null, { status: 404 });

		const result = await deleteS2ChatStream({
			organizationId: "org-1",
			chatId: "chat-1",
			fetchFn: fetchFn as unknown as typeof fetch,
		});

		expect(result).toEqual({
			stream: "orgs/org-1/chats/chat-1",
			deleted: false,
		});
	});
});

describe("buildS2AppendPayload", () => {
	test("wraps chat messages in the expected record envelope", () => {
		expect(
			buildS2AppendPayload({
				v: 1,
				id: "message-1",
				chatId: "chat-1",
				organizationId: "org-1",
				authorUserId: "agent-1",
				createdAt: "2026-04-18T12:00:00.000Z",
				content: "hello",
				contentSha256: "content-hash",
				signature: {
					kid: "test-chat-key",
					alg: "ES256",
					value: "sig",
				},
			}),
		).toMatchObject({
			records: [
				{
					headers: [
						["type", "chat.message"],
						["schema-version", "1"],
						["chat-id", "chat-1"],
						["organization-id", "org-1"],
						["author-user-id", "agent-1"],
					],
					timestamp: 1_776_513_600_000,
				},
			],
		});
	});
});

describe("appendChatMessage", () => {
	test("appends a chat record with the server token and returns the S2 ack", async () => {
		const calls: { url: string; method?: string; authorization?: string; body?: unknown }[] = [];
		const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({
				url: String(input),
				method: init?.method,
				authorization: new Headers(init?.headers).get("Authorization") ?? undefined,
				body: JSON.parse(String(init?.body)),
			});
			return new Response(
				JSON.stringify({
					start: { seq_num: 7, timestamp: 1_776_513_600_000 },
					end: { seq_num: 8, timestamp: 1_776_513_600_000 },
					tail: { seq_num: 8, timestamp: 1_776_513_600_000 },
				}),
				{ status: 200 },
			);
		};

		const result = await appendChatMessage({
			record: {
				v: 1,
				id: "message-1",
				chatId: "chat-1",
				organizationId: "org-1",
				authorUserId: "agent-1",
				createdAt: "2026-04-18T12:00:00.000Z",
				content: "hello",
				contentSha256: "content-hash",
				signature: {
					kid: "test-chat-key",
					alg: "ES256",
					value: "sig",
				},
			},
			fetchFn: fetchFn as unknown as typeof fetch,
		});

		expect(result).toEqual({
			stream: "orgs/org-1/chats/chat-1",
			start: { seq_num: 7, timestamp: 1_776_513_600_000 },
			end: { seq_num: 8, timestamp: 1_776_513_600_000 },
			tail: { seq_num: 8, timestamp: 1_776_513_600_000 },
		});
		expect(calls).toEqual([
			{
				url: "https://basin.example/v1/streams/orgs%2Forg-1%2Fchats%2Fchat-1/records",
				method: "POST",
				authorization: "Bearer service-token",
				body: {
					records: [
						{
							body: JSON.stringify({
								v: 1,
								id: "message-1",
								chatId: "chat-1",
								organizationId: "org-1",
								authorUserId: "agent-1",
								createdAt: "2026-04-18T12:00:00.000Z",
								content: "hello",
								contentSha256: "content-hash",
								signature: {
									kid: "test-chat-key",
									alg: "ES256",
									value: "sig",
								},
							}),
							headers: [
								["type", "chat.message"],
								["schema-version", "1"],
								["chat-id", "chat-1"],
								["organization-id", "org-1"],
								["author-user-id", "agent-1"],
							],
							timestamp: 1_776_513_600_000,
						},
					],
				},
			},
		]);
	});
});

describe("signChatMessage", () => {
	test("binds signatures to org, chat, author, message id, timestamp, and content hash", async () => {
		const signature = await signChatMessage({
			organizationId: "org-1",
			chatId: "chat-1",
			authorUserId: "agent-1",
			clientMessageId: "message-1",
			contentSha256: "content-hash",
			createdAt: new Date("2026-04-18T12:00:00.000Z"),
		});
		const publicJwk = await getChatMessageVerificationJwk();
		const publicKey = await crypto.subtle.importKey("jwk", publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, [
			"verify",
		]);
		const payload = getChatMessageSigningPayload({
			organizationId: "org-1",
			chatId: "chat-1",
			authorUserId: "agent-1",
			clientMessageId: "message-1",
			createdAt: "2026-04-18T12:00:00.000Z",
			contentSha256: "content-hash",
		});

		const isValid = await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			publicKey,
			base64UrlDecode(signature.signature),
			new TextEncoder().encode(payload),
		);

		expect(signature).toMatchObject({
			v: 1,
			chatId: "chat-1",
			organizationId: "org-1",
			authorUserId: "agent-1",
			createdAt: "2026-04-18T12:00:00.000Z",
			kid: "test-chat-key",
			alg: "ES256",
		});
		expect(isValid).toBe(true);
	});
});
