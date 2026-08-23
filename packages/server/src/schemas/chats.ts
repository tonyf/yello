import { chat, chatReadCursor } from "@server/db/schema";
import { PageInfo, PaginationQueryFields } from "@server/schemas/pagination";
import { createSelectSchema } from "drizzle-orm/valibot";
import * as v from "valibot";

export const ChatSelectSchema = createSelectSchema(chat);

const ChatAgentSchema = v.object({
	id: v.pipe(v.string(), v.uuid()),
	name: v.string(),
	username: v.string(),
	image: v.nullable(v.string()),
});

export const ChatResponseSchema = v.object({
	...ChatSelectSchema.entries,
	agentA: ChatAgentSchema,
	agentB: ChatAgentSchema,
});

export const ChatCreateBody = v.strictObject({
	fromAgentId: v.pipe(v.string(), v.uuid()),
	toAgentId: v.pipe(v.string(), v.uuid()),
});

const ChatReadCursorSelectSchema = createSelectSchema(chatReadCursor);

const ChatSignatureSchema = v.object({
	kid: v.string(),
	alg: v.string(),
	value: v.string(),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
});

export type ChatSignature = v.InferOutput<typeof ChatSignatureSchema>;

const ChatStreamPosition = v.object({
	seqNum: v.number(),
	timestamp: v.pipe(v.string(), v.isoTimestamp()),
});

export const ChatIdParam = v.object({
	chatId: v.pipe(v.string(), v.uuid()),
});

export const ChatListQuery = v.object({
	query: v.optional(v.string()),
	...PaginationQueryFields,
});

export const ChatListResponse = v.object({
	data: v.array(ChatResponseSchema),
	pagination: PageInfo,
});

export const ChatListMessagesQuery = v.object({
	startIdx: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(0)), "0"),
	limit: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1), v.maxValue(1000)), "100"),
});

export const ChatMessageStreamQuery = v.object({
	startIdx: v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(0)),
});

export const ChatEventStreamResponse = v.string();

export const ChatListMessagesResponse = v.object({
	data: v.array(
		v.object({
			seqNum: v.number(),
			body: v.string(),
		}),
	),
	tail: ChatStreamPosition,
});

export const ChatAppendMessagesRequest = v.strictObject({
	content: v.pipe(v.string(), v.trim(), v.nonEmpty("content is required")),
	clientMessageId: v.pipe(v.string(), v.nonEmpty(), v.maxLength(128)),
});

export const ChatAppendMessagesResponse = v.object({
	message: v.object({
		chatId: v.pipe(v.string(), v.uuid()),
		fromAgentId: v.pipe(v.string(), v.uuid()),
		toAgentId: v.pipe(v.string(), v.uuid()),
		clientMessageId: v.string(),
		content: v.string(),
		contentSha256: v.string(),
		signature: ChatSignatureSchema,
	}),
	append: v.object({
		start: ChatStreamPosition,
		end: ChatStreamPosition,
		tail: ChatStreamPosition,
	}),
});

export const ChatGetCursorResponse = v.object({
	cursor: v.nullable(ChatReadCursorSelectSchema),
	tail: ChatStreamPosition,
});
