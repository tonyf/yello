import * as z from "zod";

/** Browser-safe schemas and codecs for records carried by the chat history stream. */

export const ChatMessageSignatureSchema = z.compile(
	z.looseObject({
		kid: z.string(),
		alg: z.string(),
		value: z.string(),
		createdAt: z.string(),
	}),
);

export type ChatMessageSignature = z.infer<typeof ChatMessageSignatureSchema>;

export const ChatMessageSchema = z.compile(
	z.looseObject({
		chatId: z.string(),
		fromAgentId: z.string(),
		toAgentId: z.string(),
		clientMessageId: z.string(),
		content: z.string(),
		contentSha256: z.string(),
		signature: ChatMessageSignatureSchema,
	}),
);

export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const CHAT_CONTROL_EVENTS = [
	"permission.request.created",
	"permission.request.updated",
	"permission.request.decided",
	"permission.grant.revoked",
	"policy.updated",
	"stream.checkpoint",
] as const;

export const ChatControlEventSchema = z.compile(z.enum(CHAT_CONTROL_EVENTS));
export type ChatControlEvent = z.infer<typeof ChatControlEventSchema>;

export const ChatControlRecordV1Schema = z.compile(
	z.looseObject({
		v: z.literal(1),
		type: z.literal("chat.control"),
		event: ChatControlEventSchema,
		chatId: z.string(),
		senderAgentId: z.string(),
		refId: z.string().nullable(),
		createdAt: z.string(),
	}),
);

export type ChatControlRecordV1 = z.infer<typeof ChatControlRecordV1Schema>;

export const ChatRecordSchema = z.compile(z.union([ChatControlRecordV1Schema, ChatMessageSchema]));

export type ChatStreamEvent =
	| { type: "message"; seqNum: number; message: ChatMessage }
	| { type: "control"; seqNum: number; control: ChatControlRecordV1 }
	| { type: "invalid"; seqNum: number; raw: string };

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

export function parseChatRecord(seqNum: number, raw: string): ChatStreamEvent {
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return { type: "invalid", seqNum, raw };
	}

	const control = ChatControlRecordV1Schema.safeParse(body);
	if (control.success) return { type: "control", seqNum, control: control.data };

	const message = ChatMessageSchema.safeParse(body);
	if (message.success) return { type: "message", seqNum, message: message.data };

	return { type: "invalid", seqNum, raw };
}
