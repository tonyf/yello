import type { CryptoJsonWebKey } from "./api";

export type S2ChatAccessMode = "read" | "read-write";

export type ChatMessageRecordV1 = {
	v: 1;
	id: string;
	chatId: string;
	organizationId: string;
	authorUserId: string;
	createdAt: string;
	content: string;
	contentSha256: string;
	signature: {
		kid: string;
		alg: "ES256";
		value: string;
	};
};

export type S2Record = {
	seq_num: number;
	timestamp: number;
	body: string;
	headers?: string[][];
};

export type S2Batch = {
	records: S2Record[];
	tail?: {
		seq_num: number;
		timestamp: number;
	};
};

export type VerifiedChatMessage = ChatMessageRecordV1 & {
	seqNum: number;
	timestamp: number;
	isValid: boolean;
	invalidReason?: string;
};

const CHAT_MESSAGE_SIGNING_VERSION = "yello.chat.message.v1";

export async function sha256Base64Url(content: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return base64UrlEncode(new Uint8Array(digest));
}

export function buildChatMessageSigningPayload(input: {
	organizationId: string;
	chatId: string;
	authorUserId: string;
	clientMessageId: string;
	createdAt: string;
	contentSha256: string;
}) {
	return [
		CHAT_MESSAGE_SIGNING_VERSION,
		input.organizationId,
		input.chatId,
		input.authorUserId,
		input.clientMessageId,
		input.createdAt,
		input.contentSha256,
	].join("\n");
}

export async function verifyChatMessageRecord(
	record: S2Record,
	verificationJwk: CryptoJsonWebKey,
): Promise<VerifiedChatMessage> {
	let message: ChatMessageRecordV1;
	try {
		message = JSON.parse(record.body) as ChatMessageRecordV1;
	} catch {
		return invalidRecord(record, "Message body is not valid JSON");
	}

	if (!isChatMessageRecord(message)) {
		return invalidRecord(record, "Message body does not match chat message schema");
	}

	const expectedHash = await sha256Base64Url(message.content);
	if (expectedHash !== message.contentSha256) {
		return invalidMessage(record, message, "Content hash mismatch");
	}

	const verificationKid = verificationJwk.kid;
	if (message.signature.kid !== verificationKid || message.signature.alg !== "ES256") {
		return invalidMessage(record, message, "Signature key mismatch");
	}

	const payload = buildChatMessageSigningPayload({
		organizationId: message.organizationId,
		chatId: message.chatId,
		authorUserId: message.authorUserId,
		clientMessageId: message.id,
		createdAt: message.createdAt,
		contentSha256: message.contentSha256,
	});

	const publicKey = await crypto.subtle.importKey(
		"jwk",
		verificationJwk as Record<string, unknown>,
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["verify"],
	);
	const ok = await crypto.subtle.verify(
		{ name: "ECDSA", hash: "SHA-256" },
		publicKey,
		base64UrlDecode(message.signature.value),
		new TextEncoder().encode(payload),
	);

	if (!ok) {
		return invalidMessage(record, message, "Signature verification failed");
	}

	return {
		...message,
		seqNum: record.seq_num,
		timestamp: record.timestamp,
		isValid: true,
	};
}

export function consumeS2SseText(buffer: string, chunk: string, onBatch: (batch: S2Batch) => void): string {
	const combined = buffer + chunk;
	const parts = combined.split(/\r?\n\r?\n/);
	const remainder = parts.pop() ?? "";

	for (const part of parts) {
		const event = parseSseEvent(part);
		if (event.event !== "batch" || !event.data) continue;
		onBatch(JSON.parse(event.data) as S2Batch);
	}

	return remainder;
}

export function buildS2AppendPayload(record: ChatMessageRecordV1) {
	const timestamp = Date.parse(record.createdAt);
	return {
		records: [
			{
				body: JSON.stringify(record),
				headers: [
					["type", "chat.message"],
					["schema-version", "1"],
					["chat-id", record.chatId],
					["organization-id", record.organizationId],
					["author-user-id", record.authorUserId],
				],
				timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
			},
		],
	};
}

function parseSseEvent(block: string) {
	let event = "message";
	const data: string[] = [];

	for (const line of block.split(/\r?\n/)) {
		if (!line || line.startsWith(":")) continue;
		if (line.startsWith("event:")) {
			event = line.slice("event:".length).trim();
		}
		if (line.startsWith("data:")) {
			data.push(line.slice("data:".length).trimStart());
		}
	}

	return { event, data: data.join("\n") };
}

function isChatMessageRecord(value: unknown): value is ChatMessageRecordV1 {
	if (!value || typeof value !== "object") return false;
	const record = value as Partial<ChatMessageRecordV1>;
	return (
		record.v === 1 &&
		typeof record.id === "string" &&
		typeof record.chatId === "string" &&
		typeof record.organizationId === "string" &&
		typeof record.authorUserId === "string" &&
		typeof record.createdAt === "string" &&
		typeof record.content === "string" &&
		typeof record.contentSha256 === "string" &&
		!!record.signature &&
		record.signature.alg === "ES256" &&
		typeof record.signature.kid === "string" &&
		typeof record.signature.value === "string"
	);
}

function invalidRecord(record: S2Record, reason: string): VerifiedChatMessage {
	return {
		v: 1,
		id: `invalid-${record.seq_num}`,
		chatId: "",
		organizationId: "",
		authorUserId: "",
		createdAt: new Date(record.timestamp).toISOString(),
		content: "",
		contentSha256: "",
		signature: { kid: "", alg: "ES256", value: "" },
		seqNum: record.seq_num,
		timestamp: record.timestamp,
		isValid: false,
		invalidReason: reason,
	};
}

function invalidMessage(record: S2Record, message: ChatMessageRecordV1, reason: string): VerifiedChatMessage {
	return {
		...message,
		seqNum: record.seq_num,
		timestamp: record.timestamp,
		isValid: false,
		invalidReason: reason,
	};
}

function base64UrlEncode(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64url");
}

function base64UrlDecode(value: string): ArrayBuffer {
	const bytes = Buffer.from(value, "base64url");
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
