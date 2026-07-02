export type S2ChatAccessMode = "read" | "read-write";

export type S2ChatAccess = {
	basin: string;
	endpoint: string;
	stream: string;
	accessToken: string;
	expiresAt: string;
	mode: S2ChatAccessMode;
	verificationJwk: JsonWebKey;
};

export type ChatMessageSignature = {
	v: 1;
	chatId: string;
	organizationId: string;
	authorUserId: string;
	createdAt: string;
	kid: string;
	alg: "ES256";
	signature: string;
	contentSha256: string;
	sanitizedContent: string;
};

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

export type S2AppendPosition = {
	seq_num: number;
	timestamp: number;
};

export type SendChatMessageResult = {
	message: ChatMessageRecordV1;
	append: {
		start: S2AppendPosition;
		end: S2AppendPosition;
		tail: S2AppendPosition;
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

export const CHAT_CONTROL_EVENTS = [
	"rejection.recorded",
	"permission.request.created",
	"permission.request.decided",
	"permission.grant.revoked",
	"policy.updated",
] as const;

export type ChatControlEvent = (typeof CHAT_CONTROL_EVENTS)[number];

/**
 * Thin, unsigned control record appended to a chat's S2 stream when sender-scoped chat state changes
 * (rejections, permission requests/grants, policy). Carries ids only — never message content or PII —
 * because the stream is readable by both participants while the underlying state is sender-scoped.
 * Clients treat it purely as an invalidation signal and refetch the REST endpoint they are authorized
 * to read; a missed event degrades to the slow safety-net poll, never to wrong data.
 */
export type ChatControlRecordV1 = {
	v: 1;
	type: "chat.control";
	event: ChatControlEvent;
	chatId: string;
	organizationId: string;
	/** The participant whose outbound state changed (message author / requesting agent). */
	senderUserId: string;
	/** Id of the rejection, permission request, or grant this event refers to; advisory only. */
	refId: string | null;
	createdAt: string;
};

export type ChatControlSignal = ChatControlRecordV1 & {
	seqNum: number;
	timestamp: number;
};

type ChatVerificationJwk = JsonWebKey & {
	kid?: string;
};

const CHAT_MESSAGE_SIGNING_VERSION = "yello.chat.message.v1";

export async function sha256Base64Url(content: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return base64UrlEncode(digest);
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

export async function verifyChatMessageRecord(record: S2Record, verificationJwk: JsonWebKey) {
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

	const verificationKid = (verificationJwk as ChatVerificationJwk).kid;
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
		verificationJwk,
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
	} satisfies VerifiedChatMessage;
}

export function consumeS2SseText(buffer: string, chunk: string, onBatch: (batch: S2Batch) => void) {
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

export function getS2RecordHeader(record: S2Record, name: string): string | undefined {
	for (const header of record.headers ?? []) {
		if (header[0] === name) return header[1];
	}
	return undefined;
}

/**
 * Whether an S2 record is a chat control record rather than a chat message. Prefers the `type`
 * record header; falls back to sniffing the body so classification survives readers that drop
 * headers. Anything that is not recognizably a control record is treated as a message candidate.
 */
export function isChatControlS2Record(record: S2Record): boolean {
	const headerType = getS2RecordHeader(record, "type");
	if (headerType) return headerType === "chat.control";
	try {
		const body = JSON.parse(record.body) as { type?: unknown };
		return body.type === "chat.control";
	} catch {
		return false;
	}
}

/** Parses a control record; null when malformed. Callers should silently skip nulls. */
export function parseChatControlRecord(record: S2Record): ChatControlSignal | null {
	let body: unknown;
	try {
		body = JSON.parse(record.body);
	} catch {
		return null;
	}
	if (!isChatControlRecordV1(body)) return null;
	return { ...body, seqNum: record.seq_num, timestamp: record.timestamp };
}

export function controlSignalQueryKeys(signal: ChatControlSignal): unknown[][] {
	switch (signal.event) {
		case "rejection.recorded":
			return [["chats", "rejections", signal.chatId]];
		case "permission.request.created":
		case "permission.request.decided":
		case "policy.updated":
			return [["chats", "permissions", signal.chatId]];
		case "permission.grant.revoked":
			return [
				["chats", "permissions", signal.chatId],
				["chats", "piiReveals", signal.chatId],
			];
	}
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

function isChatControlRecordV1(value: unknown): value is ChatControlRecordV1 {
	if (!value || typeof value !== "object") return false;
	const record = value as Partial<ChatControlRecordV1>;
	return (
		record.v === 1 &&
		record.type === "chat.control" &&
		typeof record.event === "string" &&
		(CHAT_CONTROL_EVENTS as readonly string[]).includes(record.event) &&
		typeof record.chatId === "string" &&
		typeof record.organizationId === "string" &&
		typeof record.senderUserId === "string" &&
		(record.refId === null || typeof record.refId === "string") &&
		typeof record.createdAt === "string"
	);
}

export function isS2StreamNotFoundError(status: number, body: string) {
	if (status !== 404) return false;
	try {
		const parsed = JSON.parse(body) as { code?: unknown };
		return parsed.code === "stream_not_found";
	} catch {
		return false;
	}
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

function base64UrlEncode(value: ArrayBuffer) {
	return btoa(String.fromCharCode(...new Uint8Array(value)))
		.replace(/=/g, "")
		.replace(/\+/g, "-")
		.replace(/\//g, "_");
}

function base64UrlDecode(value: string) {
	const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}
