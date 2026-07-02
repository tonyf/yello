import { describe, expect, test } from "vitest";
import {
	buildChatMessageSigningPayload,
	buildS2AppendPayload,
	type ChatControlRecordV1,
	type ChatMessageRecordV1,
	consumeS2SseText,
	controlSignalQueryKeys,
	isChatControlS2Record,
	isS2StreamNotFoundError,
	parseChatControlRecord,
	type S2Record,
	sha256Base64Url,
	verifyChatMessageRecord,
} from "@/lib/s2-chat";

function base64UrlEncode(value: ArrayBuffer) {
	return btoa(String.fromCharCode(...new Uint8Array(value)))
		.replace(/=/g, "")
		.replace(/\+/g, "-")
		.replace(/\//g, "_");
}

async function createSignedRecord(content = "hello") {
	const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
	const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
	const verificationJwk = publicJwk as JsonWebKey & {
		alg?: string;
		key_ops?: string[];
		kid?: string;
	};
	verificationJwk.kid = "test-key";
	verificationJwk.alg = "ES256";
	verificationJwk.key_ops = ["verify"];

	const contentSha256 = await sha256Base64Url(content);
	const payload = buildChatMessageSigningPayload({
		organizationId: "org-1",
		chatId: "chat-1",
		authorUserId: "agent-1",
		clientMessageId: "message-1",
		createdAt: "2026-04-18T12:00:00.000Z",
		contentSha256,
	});
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		keyPair.privateKey,
		new TextEncoder().encode(payload),
	);

	const record: ChatMessageRecordV1 = {
		v: 1,
		id: "message-1",
		chatId: "chat-1",
		organizationId: "org-1",
		authorUserId: "agent-1",
		createdAt: "2026-04-18T12:00:00.000Z",
		content,
		contentSha256,
		signature: {
			kid: "test-key",
			alg: "ES256",
			value: base64UrlEncode(signature),
		},
	};

	return { publicJwk: verificationJwk, record };
}

describe("consumeS2SseText", () => {
	test("parses batch events across chunks and returns the trailing remainder", () => {
		const batches: unknown[] = [];
		const first = consumeS2SseText("", 'event: batch\ndata: {"records":[]', (batch) => batches.push(batch));
		const second = consumeS2SseText(first, "}\n\n:event comment\n\nevent: done\n\n", (batch) => batches.push(batch));

		expect(second).toBe("");
		expect(batches).toEqual([{ records: [] }]);
	});
});

describe("verifyChatMessageRecord", () => {
	test("validates hashes and ES256 signatures", async () => {
		const { publicJwk, record } = await createSignedRecord();

		const verified = await verifyChatMessageRecord(
			{ seq_num: 7, timestamp: 1_776_512_000_000, body: JSON.stringify(record) },
			publicJwk,
		);

		expect(verified).toMatchObject({
			id: "message-1",
			content: "hello",
			seqNum: 7,
			isValid: true,
		});
	});

	test("flags tampered content", async () => {
		const { publicJwk, record } = await createSignedRecord();

		const verified = await verifyChatMessageRecord(
			{
				seq_num: 8,
				timestamp: 1_776_512_000_000,
				body: JSON.stringify({ ...record, content: "tampered" }),
			},
			publicJwk,
		);

		expect(verified).toMatchObject({
			id: "message-1",
			isValid: false,
			invalidReason: "Content hash mismatch",
		});
	});
});

describe("buildS2AppendPayload", () => {
	test("adds the expected S2 record headers", async () => {
		const { record } = await createSignedRecord();

		expect(buildS2AppendPayload(record)).toMatchObject({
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

describe("isS2StreamNotFoundError", () => {
	test("matches S2 stream_not_found 404 responses", () => {
		expect(
			isS2StreamNotFoundError(
				404,
				JSON.stringify({
					code: "stream_not_found",
					message: "Stream not found",
				}),
			),
		).toBe(true);
	});

	test("does not match other 404 or invalid bodies", () => {
		expect(isS2StreamNotFoundError(404, JSON.stringify({ code: "other" }))).toBe(false);
		expect(isS2StreamNotFoundError(500, JSON.stringify({ code: "stream_not_found" }))).toBe(false);
		expect(isS2StreamNotFoundError(404, "Stream not found")).toBe(false);
	});
});

const controlBody: ChatControlRecordV1 = {
	v: 1,
	type: "chat.control",
	event: "rejection.recorded",
	chatId: "chat-1",
	organizationId: "org-1",
	senderUserId: "user-1",
	refId: "rejection-1",
	createdAt: "2026-07-02T00:00:00.000Z",
};

function controlRecord(body: unknown, headers?: string[][]): S2Record {
	return { seq_num: 7, timestamp: 1_751_414_400_000, body: JSON.stringify(body), headers };
}

describe("chat control records", () => {
	test("classifies by the type header, with body sniffing as fallback", () => {
		expect(isChatControlS2Record(controlRecord(controlBody, [["type", "chat.control"]]))).toBe(true);
		expect(isChatControlS2Record(controlRecord({ v: 1, content: "hi" }, [["type", "chat.message"]]))).toBe(false);
		expect(isChatControlS2Record(controlRecord(controlBody))).toBe(true);
		expect(isChatControlS2Record({ seq_num: 1, timestamp: 0, body: "not json" })).toBe(false);
	});

	test("parses a well-formed control record and rejects malformed ones", () => {
		expect(parseChatControlRecord(controlRecord(controlBody))).toEqual({
			...controlBody,
			seqNum: 7,
			timestamp: 1_751_414_400_000,
		});
		expect(parseChatControlRecord(controlRecord({ ...controlBody, event: "unknown.event" }))).toBeNull();
		expect(parseChatControlRecord({ seq_num: 1, timestamp: 0, body: "not json" })).toBeNull();
	});
});

describe("controlSignalQueryKeys", () => {
	const signal = { ...controlBody, seqNum: 7, timestamp: 0 };

	test("rejection events invalidate the chat's rejections queries", () => {
		expect(controlSignalQueryKeys(signal)).toEqual([["chats", "rejections", "chat-1"]]);
	});

	test("permission and policy events invalidate the chat's permissions queries", () => {
		for (const event of ["permission.request.created", "permission.request.decided", "policy.updated"] as const) {
			expect(controlSignalQueryKeys({ ...signal, event })).toEqual([["chats", "permissions", "chat-1"]]);
		}
	});

	test("grant revocation events invalidate permissions and reveal values", () => {
		expect(controlSignalQueryKeys({ ...signal, event: "permission.grant.revoked" })).toEqual([
			["chats", "permissions", "chat-1"],
			["chats", "piiReveals", "chat-1"],
		]);
	});
});
