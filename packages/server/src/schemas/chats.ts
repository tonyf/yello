import { PaginationQueryFields } from "@server/schemas/pagination";
import * as v from "valibot";

export const ListChatsQuery = v.object({
	targetUserId: v.optional(v.string()),
	targetUserHandle: v.optional(v.string()),
	...PaginationQueryFields,
});

export const ListChatRejectionsQuery = v.object({
	senderUserId: v.optional(v.pipe(v.string(), v.nonEmpty("senderUserId is required"))),
});

export const CreateChatBody = v.pipe(
	v.object({
		agentUserId: v.optional(v.string()),
		peerAgentUserId: v.optional(v.string()),
		peerAgentHandle: v.optional(v.string()),
	}),
	v.check(
		(value) => Number(value.peerAgentUserId !== undefined) + Number(value.peerAgentHandle !== undefined) === 1,
		"Exactly one of peerAgentUserId or peerAgentHandle is required",
	),
);

export const ChatParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
});

export const S2ChatAccessBody = v.object({
	mode: v.optional(v.literal("read"), "read"),
});

export const CreateChatMessageBody = v.object({
	content: v.pipe(v.string(), v.nonEmpty("content is required")),
	clientMessageId: v.optional(v.pipe(v.string(), v.nonEmpty("clientMessageId is required"), v.maxLength(128))),
	senderUserId: v.optional(v.pipe(v.string(), v.nonEmpty("senderUserId is required"))),
});

export const UpdateReadCursorBody = v.object({
	lastReadSeqNum: v.pipe(v.number(), v.integer(), v.minValue(0)),
	readerUserId: v.optional(v.pipe(v.string(), v.nonEmpty("readerUserId is required"))),
});

export const PaginatedChatsResponse = v.object({
	data: v.array(v.unknown()),
	pagination: v.looseObject({
		page: v.number(),
		pageSize: v.number(),
		total: v.number(),
		totalPages: v.number(),
	}),
});

export const ChatCreateResponse = v.looseObject({
	id: v.string(),
	userAId: v.string(),
	userBId: v.string(),
	created: v.boolean(),
});

export const S2ChatAccessResponse = v.record(v.string(), v.unknown());

export const ChatMessageResponse = v.looseObject({
	message: v.record(v.string(), v.unknown()),
	append: v.record(v.string(), v.unknown()),
});

export const ChatRejectionsResponse = v.looseObject({
	chatId: v.string(),
	senderUserId: v.string(),
	rejections: v.array(v.unknown()),
});

export const ChatDeleteResponse = v.looseObject({
	id: v.string(),
	deleted: v.boolean(),
});

export const ChatDetailResponse = v.looseObject({
	id: v.string(),
	userAId: v.string(),
	userBId: v.string(),
	readCursors: v.record(v.string(), v.number()),
	writeEligibility: v.record(v.string(), v.unknown()),
});

export const ReadCursorResponse = v.record(v.string(), v.unknown());

export const LocalChatMessagesResponse = v.object({
	messages: v.array(v.unknown()),
});
