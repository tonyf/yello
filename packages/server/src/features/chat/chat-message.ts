import { decodeSecretEncryptionKey } from "@server/infra/secret-encryption";
import type { ChatSignature } from "@server/schemas/chats";

const SIGNING_VERSION = "yello.chat.message.v1";
const CLIENT_MESSAGE_ID_VERSION = "yello.chat.client-message-id.v1";
const SEND_REQUEST_FINGERPRINT_VERSION = "yello.chat.send-request-fingerprint.v1";

export type ChatMessageRecord = {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	clientMessageId: string;
	content: string;
	contentSha256: string;
	signature: ChatSignature;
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

let signingKey: { privateKey: CryptoKey; kid: string } | undefined;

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

export async function deriveClientMessageId(input: { chatId: string; fromAgentId: string; clientMessageId: string }) {
	return keyedDigest([CLIENT_MESSAGE_ID_VERSION, input.chatId, input.fromAgentId, input.clientMessageId].join("\n"));
}

export async function deriveSendRequestFingerprint(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	content: string;
}) {
	return keyedDigest(
		[SEND_REQUEST_FINGERPRINT_VERSION, input.chatId, input.fromAgentId, input.toAgentId, input.content].join("\n"),
	);
}

async function keyedDigest(value: string) {
	const key = await getClientMessageIdKey();
	const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
	return Buffer.from(mac).toString("base64url");
}

export async function hashChatMessage(content: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return Buffer.from(digest).toString("base64url");
}

export async function signChatMessage(input: {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	contentSha256: string;
	createdAt?: Date;
}) {
	const createdAt = (input.createdAt ?? new Date()).toISOString();
	const material = await getSigningKey();
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		material.privateKey,
		new TextEncoder().encode(getChatMessageSigningPayload({ ...input, createdAt })),
	);

	return {
		kid: material.kid,
		alg: "ES256",
		value: Buffer.from(signature).toString("base64url"),
		createdAt,
	} satisfies ChatSignature;
}

let clientMessageIdKey: Promise<CryptoKey> | undefined;

function getClientMessageIdKey() {
	if (clientMessageIdKey) return clientMessageIdKey;

	if (process.env.NODE_ENV !== "production" && process.env.YELLO_E2E_LOCAL_S2 === "1") {
		clientMessageIdKey = crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
			"sign",
		]) as Promise<CryptoKey>;
		return clientMessageIdKey;
	}

	const raw = process.env.SECRETS_ENCRYPTION_KEY;
	if (!raw) throw new Error("SECRETS_ENCRYPTION_KEY is required to derive client message ids");
	const keyBytes = decodeSecretEncryptionKey(raw);
	clientMessageIdKey = crypto.subtle.importKey(
		"raw",
		keyBytes as unknown as ArrayBuffer,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return clientMessageIdKey;
}

async function getSigningKey() {
	if (signingKey) return signingKey;

	if (process.env.NODE_ENV !== "production" && process.env.YELLO_E2E_LOCAL_S2 === "1") {
		const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
			"sign",
			"verify",
		])) as CryptoKeyPair;
		signingKey = { privateKey: keyPair.privateKey, kid: "e2e-local-chat-signing" };
		return signingKey;
	}

	const rawJwk = process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK;
	if (!rawJwk) throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK is not configured");
	const jwk = JSON.parse(rawJwk) as SigningJwk;
	if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d || !jwk.x || !jwk.y) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be a P-256 private JWK");
	}

	signingKey = {
		kid: jwk.kid ?? "chat-message-signing",
		privateKey: await crypto.subtle.importKey(
			"jwk",
			{ ...jwk, alg: "ES256", key_ops: ["sign"], ext: false },
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["sign"],
		),
	};
	return signingKey;
}
