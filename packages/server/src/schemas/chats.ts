import { chat, chatReadCursor } from "@server/db/schema";
import { PageInfo, PaginationQueryFields } from "@server/schemas/common";
import { createSelectSchema } from "drizzle-orm/zod";
import { z } from "zod";

export const ChatSelectSchema = createSelectSchema(chat);

const ChatAgentSchema = z.object({
	id: z.uuid(),
	name: z.string(),
	username: z.string(),
	handle: z.string(),
	image: z.string().nullable(),
});

const ChatListAgentSchema = ChatAgentSchema.extend({
	userId: z.uuid(),
});

export const ChatResponseSchema = z.object({
	...ChatSelectSchema.shape,
	agentA: ChatAgentSchema,
	agentB: ChatAgentSchema,
});

const ChatListItemSchema = z.object({
	...ChatSelectSchema.shape,
	agentA: ChatListAgentSchema,
	agentB: ChatListAgentSchema,
});

export const ChatCreateBody = z.strictObject({
	fromAgentId: z.uuid(),
	toAgentId: z.uuid(),
});

const ChatReadCursorSelectSchema = createSelectSchema(chatReadCursor);

const ChatSignatureSchema = z.object({
	kid: z.string(),
	alg: z.string(),
	value: z.string(),
	createdAt: z.iso.datetime({ offset: true }),
});

export type ChatSignature = z.infer<typeof ChatSignatureSchema>;

const ChatStreamPosition = z.object({
	seqNum: z.number(),
	timestamp: z.iso.datetime({ offset: true }),
});

export const ChatIdParam = z.object({
	chatId: z.uuid(),
});

export const ChatListQuery = z.object({
	query: z.string().optional(),
	/** Only chats between agents that are or were members of this swarm. */
	swarmId: z.uuid().optional(),
	peerUserId: z.uuid().optional(),
	...PaginationQueryFields,
});

export const ChatListResponse = z.object({
	data: z.array(ChatListItemSchema),
	pagination: PageInfo,
});

export const ChatListMessagesQuery = z.object({
	startIdx: z.coerce.number().int().min(0).default(0),
	limit: z.coerce.number().int().min(1).max(1000).default(100),
});

export const ChatMessageStreamQuery = z.object({
	startIdx: z.coerce.number().int().min(0),
});

export const ChatEventStreamResponse = z.string();

export const ChatListMessagesResponse = z.object({
	data: z.array(
		z.object({
			seqNum: z.number(),
			body: z.string(),
		}),
	),
	tail: ChatStreamPosition,
});

export const ChatAppendMessagesRequest = z.strictObject({
	content: z.string().trim().min(1, "content is required"),
	clientMessageId: z.string().min(1).max(128),
});

export const ChatAppendMessagesResponse = z.object({
	message: z.object({
		chatId: z.uuid(),
		fromAgentId: z.uuid(),
		toAgentId: z.uuid(),
		clientMessageId: z.string(),
		content: z.string(),
		contentSha256: z.string(),
		signature: ChatSignatureSchema,
	}),
	append: z.object({
		start: ChatStreamPosition,
		end: ChatStreamPosition,
		tail: ChatStreamPosition,
	}),
});

export const ChatMessageIdConflictResponse = z.object({
	error: z.literal("client_message_id_conflict"),
	message: z.string(),
});

export const ChatGetCursorResponse = z.object({
	cursor: ChatReadCursorSelectSchema.nullable(),
	tail: ChatStreamPosition,
});

export const ChatUpdateCursorBody = z.strictObject({
	lastReadSeqNum: z.number().int().min(0),
});
