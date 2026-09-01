import { createHmac, randomBytes } from "node:crypto";
import { decodeSecretEncryptionKey } from "@server/infra/secret-encryption";
import type { ChatMessage, ChatMessageSignature } from "@server/protocol/chat";

const SIGNING_VERSION = "yello.chat.message.v1";
const CLIENT_MESSAGE_ID_VERSION = "yello.chat.client-message-id.v1";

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

type SigningJwk = {
	crv?: string;
	d?: string;
	kid?: string;
	kty?: string;
	x?: string;
	y?: string;
	[key: string]: unknown;
};

let clientMessageIdKey: Buffer | undefined;
let signingKey:
	| {
			privateKey: CryptoKey;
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

export function deriveClientMessageId(input: { chatId: string; fromAgentId: string; clientMessageId: string }) {
	return keyedDigest([CLIENT_MESSAGE_ID_VERSION, input.chatId, input.fromAgentId, input.clientMessageId].join("\n"));
}

function keyedDigest(value: string) {
	return createHmac("sha256", getClientMessageIdKey()).update(value).digest("base64url");
}

export function hashChatMessage(content: string) {
	return Bun.CryptoHasher.hash("sha256", content, "base64url");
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

function getClientMessageIdKey() {
	if (clientMessageIdKey) {
		return clientMessageIdKey;
	}

	if (process.env.NODE_ENV !== "production" && process.env.YELLO_E2E_LOCAL_S2 === "1") {
		clientMessageIdKey = randomBytes(32);
		return clientMessageIdKey;
	}

	const raw = process.env.SECRETS_ENCRYPTION_KEY;
	if (!raw) {
		throw new Error("SECRETS_ENCRYPTION_KEY is required to derive client message ids");
	}

	clientMessageIdKey = decodeSecretEncryptionKey(raw);
	return clientMessageIdKey;
}

async function getSigningKey() {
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
			kid: "e2e-local-chat-signing",
		};

		return signingKey;
	}

	const raw = process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK;

	if (!raw) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK is not configured");
	}

	const jwk = JSON.parse(raw) as SigningJwk;
	if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d || !jwk.x || !jwk.y) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be a P-256 private JWK");
	}

	signingKey = {
		kid: jwk.kid ?? "chat-message-signing",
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
