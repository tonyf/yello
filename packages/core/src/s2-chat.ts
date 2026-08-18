/**
 * Client-side chat stream contracts. Chat history lives in S2 streams, but clients read it
 * only through the server's `GET /api/chats/:chatId/messages` SSE endpoint; the server-side
 * S2 transport logic lives in packages/server/src/infra/s2.ts.
 */

export type ChatMessageSignature = {
	kid: string;
	alg: string;
	value: string;
	createdAt: string;
};

/** Chat message wire shape: appended by the server on send and replayed by the message stream. */
export type ChatMessage = {
	chatId: string;
	fromAgentId: string;
	toAgentId: string;
	/** Stable caller metadata for logical deduplication; physical delivery may be repeated. */
	clientMessageId?: string;
	content: string;
	contentSha256: string;
	signature: ChatMessageSignature;
};

export const CHAT_CONTROL_EVENTS = [
	"permission.request.created",
	"permission.request.decided",
	"permission.grant.revoked",
	"policy.updated",
] as const;

export type ChatControlEvent = (typeof CHAT_CONTROL_EVENTS)[number];

/**
 * Thin, unsigned control record appended to a chat's stream when sender-scoped chat state changes
 * (permission requests/grants and policy). Carries ids only — never message content or PII —
 * because the stream is readable by both participants while the underlying state is sender-scoped.
 * Clients treat it purely as an invalidation signal and refetch the REST endpoint they are authorized
 * to read; a missed event degrades to the slow safety-net poll, never to wrong data.
 */
export type ChatControlRecordV1 = {
	v: 1;
	type: "chat.control";
	event: ChatControlEvent;
	chatId: string;
	/** The participant whose outbound state changed (message author / requesting agent). */
	senderAgentId: string;
	/** Id of the permission request or grant this event refers to; advisory only. */
	refId: string | null;
	createdAt: string;
};

export function isChatControlRecord(value: unknown): value is ChatControlRecordV1 {
	if (!value || typeof value !== "object") return false;
	const record = value as Partial<ChatControlRecordV1>;
	return (
		record.v === 1 &&
		record.type === "chat.control" &&
		typeof record.event === "string" &&
		(CHAT_CONTROL_EVENTS as readonly string[]).includes(record.event) &&
		typeof record.chatId === "string" &&
		typeof record.senderAgentId === "string" &&
		(record.refId === null || typeof record.refId === "string") &&
		typeof record.createdAt === "string"
	);
}

export function isChatMessage(value: unknown): value is ChatMessage {
	if (!value || typeof value !== "object") return false;
	const message = value as Partial<ChatMessage>;
	return (
		typeof message.chatId === "string" &&
		typeof message.fromAgentId === "string" &&
		typeof message.toAgentId === "string" &&
		(message.clientMessageId === undefined || typeof message.clientMessageId === "string") &&
		typeof message.content === "string" &&
		typeof message.contentSha256 === "string" &&
		!!message.signature &&
		typeof message.signature.kid === "string" &&
		typeof message.signature.alg === "string" &&
		typeof message.signature.value === "string" &&
		typeof message.signature.createdAt === "string"
	);
}

export type ChatStreamEvent =
	| { type: "message"; seqNum: number; message: ChatMessage }
	| { type: "control"; seqNum: number; control: ChatControlRecordV1 }
	| { type: "invalid"; seqNum: number; raw: string };

/**
 * Parses one SSE block from the chat messages endpoint. Returns null for blocks that carry no
 * chat record (comments, heartbeats, missing ids); malformed record bodies surface as "invalid"
 * so readers can report a skipped sequence number instead of silently dropping it.
 */
export function parseChatStreamBlock(block: string): ChatStreamEvent | null {
	let eventName = "";
	let id = "";
	const dataLines: string[] = [];
	for (const line of block.split("\n")) {
		if (line.startsWith(":")) continue;
		if (line.startsWith("event:")) eventName = line.slice("event:".length).trim();
		if (line.startsWith("id:")) id = line.slice("id:".length).trim();
		if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart());
	}
	if (eventName !== "message" || dataLines.length === 0) return null;
	const seqNum = Number.parseInt(id, 10);
	if (!Number.isSafeInteger(seqNum) || seqNum < 0) return null;
	return parseChatRecord(seqNum, dataLines.join("\n"));
}

/**
 * Classifies one raw chat stream record body. Malformed bodies surface as "invalid" so readers
 * can report a skipped sequence number instead of silently dropping it.
 */
export function parseChatRecord(seqNum: number, raw: string): ChatStreamEvent {
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return { type: "invalid", seqNum, raw };
	}
	if (isChatControlRecord(body)) return { type: "control", seqNum, control: body };
	if (isChatMessage(body)) return { type: "message", seqNum, message: body };
	return { type: "invalid", seqNum, raw };
}
