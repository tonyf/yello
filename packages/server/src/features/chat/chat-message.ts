import { canonicalJson } from "@server/features/streams/canonical";

export { canonicalJson } from "@server/features/streams/canonical";

import { createHash } from "node:crypto";
import { parseChatSigningJwk } from "@server/infra/chat-signing-key";
import type { ChatMessage, ChatMessageSignature } from "@server/protocol/chat";

const SIGNING_VERSION = "yello.chat.message.v1";

const encoder = new TextEncoder();

export type ChatMessageRecord = ChatMessage;

export type ChatStreamPosition = {
	seqNum: number;
	timestamp: string;
};

export type ChatAppendResult = {
	message: ChatMessageRecord;
	append: {
		start: ChatStreamPosition;
		end: ChatStreamPosition;
		tail: ChatStreamPosition;
	};
};

let signingKey:
	| {
			privateKey: CryptoKey;
			publicKey: CryptoKey;
			kid: string;
	  }
	| undefined;

export function getChatMessageSigningPayload(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	createdAt: string;
	contentSha256: string;
}) {
	return [
		SIGNING_VERSION,
		input.chatId,
		input.fromAgentId,
		input.toAgentId,
		input.createdAt,
		input.contentSha256,
	].join("\n");
}

export function hashChatMessage(content: string) {
	return createHash("sha256").update(content).digest("base64url");
}

export async function signChatMessage(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	contentSha256: string;
	createdAt?: Date;
}) {
	const createdAt = (input.createdAt ?? new Date()).toISOString();
	const { privateKey, kid } = await getSigningKey();

	const payload = getChatMessageSigningPayload({
		...input,
		createdAt,
	});
	const signature = await crypto.subtle.sign(
		{
			name: "ECDSA",
			hash: "SHA-256",
		},
		privateKey,
		encoder.encode(payload),
	);

	return {
		kid,
		alg: "ES256",
		value: Buffer.from(signature).toString("base64url"),
		createdAt,
	} satisfies ChatMessageSignature;
}

let signingPromise: Promise<NonNullable<typeof signingKey>> | undefined;
function getSigningKey() {
	signingPromise ??= loadSigningKey();
	return signingPromise;
}

async function loadSigningKey() {
	if (signingKey) {
		return signingKey;
	}

	if (process.env.NODE_ENV !== "production" && process.env.YELLO_E2E_LOCAL_S2 === "1") {
		const keyPair = (await crypto.subtle.generateKey(
			{
				name: "ECDSA",
				namedCurve: "P-256",
			},
			false,
			["sign", "verify"],
		)) as CryptoKeyPair;

		signingKey = {
			privateKey: keyPair.privateKey,
			publicKey: keyPair.publicKey,
			kid: "e2e-local-chat-signing",
		};

		return signingKey;
	}

	const raw = process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK;

	if (!raw) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK is not configured");
	}

	const jwk = parseChatSigningJwk(raw);

	signingKey = {
		kid: jwk.kid ?? "chat-message-signing",
		publicKey: await crypto.subtle.importKey(
			"jwk",
			{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		),
		privateKey: await crypto.subtle.importKey(
			"jwk",
			{
				...jwk,
				alg: "ES256",
				key_ops: ["sign"],
				ext: false,
			},
			{
				name: "ECDSA",
				namedCurve: "P-256",
			},
			false,
			["sign"],
		),
	};

	return signingKey;
}

export async function signConversationRecord(record: { createdAt: string }) {
	const { privateKey, kid } = await getSigningKey();
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		privateKey,
		encoder.encode(`yello.conversation.v2\n${canonicalJson(record)}`),
	);
	return {
		kid,
		alg: "ES256" as const,
		value: Buffer.from(signature).toString("base64url"),
		createdAt: record.createdAt,
	};
}
async function verificationKey(kid: string) {
	const current = await getSigningKey();
	if (kid === current.kid) return current.publicKey;
	let retired: { keys?: Array<JsonWebKey & { kid?: string }> };
	try {
		retired = JSON.parse(process.env.CHAT_MESSAGE_VERIFICATION_JWKS ?? "{}");
	} catch {
		throw new Error("Invalid retired chat verification keys");
	}
	const jwk = retired.keys?.find((key) => key.kid === kid);
	if (!jwk || jwk.d) throw new Error("A retired chat verification key is required for this message");
	return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}
async function verifyPayload(signature: ChatMessageSignature, payload: string) {
	if (signature.alg !== "ES256") return false;
	return crypto.subtle.verify(
		{ name: "ECDSA", hash: "SHA-256" },
		await verificationKey(signature.kid),
		Buffer.from(signature.value, "base64url"),
		encoder.encode(payload),
	);
}
export async function verifyConversationRecord(record: { signature: ChatMessageSignature; createdAt: string }) {
	const { signature, ...body } = record;
	return (
		signature.createdAt === record.createdAt &&
		verifyPayload(signature, `yello.conversation.v2\n${canonicalJson(body)}`)
	);
}
export async function verifyChatMessage(message: ChatMessage) {
	return (
		message.contentSha256 === hashChatMessage(message.content) &&
		verifyPayload(
			message.signature,
			getChatMessageSigningPayload({ ...message, createdAt: message.signature.createdAt }),
		)
	);
}
