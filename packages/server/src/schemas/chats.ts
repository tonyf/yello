import { chat } from "@server/db/schema";
import { Position } from "@server/protocol/directional";
import { PageInfo, PaginationQueryFields } from "@server/schemas/common";
import { createSelectSchema } from "drizzle-orm/zod";
import { z } from "zod";

export const ChatSelectSchema = createSelectSchema(chat);

const ChatAgentSchema = z.object({
	id: z.uuid(),
	name: z.string(),
	username: z.string(),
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

export const ChatIdParam = z.object({
	chatId: z.uuid(),
});

export const ChatListQuery = z.object({
	query: z.string().optional(),
	peerUserId: z.uuid().optional(),
	...PaginationQueryFields,
});

export const ChatListResponse = z.object({
	data: z.array(ChatListItemSchema),
	pagination: PageInfo,
});

export const ChatOwnerRequest = z.strictObject({
	ownerId: z.uuid(),
	context: z.string().min(1).max(1024),
	generation: z.uuid(),
	expectedOwnerId: z.uuid().nullable(),
	expectedPosition: Position,
	reviewed: z.literal(true),
});

export const ChatReadQuery = z.object({
	cursor: z.string().max(4096).optional(),
	before: z.string().max(4096).optional(),
	fromAgentId: z.uuid().optional(),
	limit: z.coerce.number().int().min(1).max(1000).default(100),
	mode: z.enum(["conversation", "delivery"]).default("conversation"),
	generation: z.uuid().optional(),
	position: Position.optional(),
});
