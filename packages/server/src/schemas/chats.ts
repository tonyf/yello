import { chat, chatReadCursor } from "@server/db/schema";
import { PaginationQueryFields } from "@server/schemas/pagination";
import { createInsertSchema, createSelectSchema, createUpdateSchema } from "drizzle-orm/valibot";
import * as v from "valibot";

export const ChatSelectSchema = createSelectSchema(chat);
export const ChatInsertSchema = createInsertSchema(chat);
export const ChatUpdateSchema = createUpdateSchema(chat);

export const ChatReadCursorSelectSchema = createSelectSchema(chatReadCursor);
export const ChatReadCursorInsertSchema = createInsertSchema(chatReadCursor);
export const ChatReadCursorUpdateSchema = createUpdateSchema(chatReadCursor);

export const ChatSignatureSchema = v.object({
	kid: v.string(),
	alg: v.string(), // TODO: make this an enum
	value: v.string(),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
});
export type ChatSignature = v.InferOutput<typeof ChatSignatureSchema>;

export const ChatStreamPosition = v.object({
	seqNum: v.number(),
	timestamp: v.pipe(v.string(), v.isoTimestamp()),
});

export const ChatIdParam = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
});

export const ChatListQuery = v.object({
	query: v.optional(v.string()),
	...PaginationQueryFields,
});

export const ChatListMessagesQuery = v.object({
	startIdx: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(0)), "0"),
	limit: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1), v.maxValue(1000)), "100"),
});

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
	content: v.pipe(v.string(), v.nonEmpty("content is required")),
	// Stable caller metadata for logical dedup of at-least-once retries. Stored as a
	// server-keyed HMAC scoped to chat+sender — raw caller bytes never reach the
	// peer-visible stream, and equality still holds because the derivation is deterministic.
	clientMessageId: v.optional(v.pipe(v.string(), v.nonEmpty(), v.maxLength(128))),
});

export const ChatAppendMessagesResponse = v.object({
	message: v.object({
		chatId: v.string(),
		fromAgentId: v.string(),
		toAgentId: v.string(),
		clientMessageId: v.optional(v.string()),
		//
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
	cursor: ChatReadCursorSelectSchema,
	tail: ChatStreamPosition,
});
