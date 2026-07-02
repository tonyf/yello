import * as v from "valibot";

export const ListChatsQuery = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId is required")),
	targetUserId: v.optional(v.string()),
	targetUserHandle: v.optional(v.string()),
});

export const ListChatRejectionsQuery = v.object({
	senderUserId: v.optional(v.string()),
});

export const CreateChatBody = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId is required")),
	userAId: v.optional(v.string()),
	userAHandle: v.optional(v.string()),
	userBId: v.optional(v.string()),
	userBHandle: v.optional(v.string()),
});

export const ChatParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
});

export const ChatPresenceParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
	clientId: v.pipe(v.string(), v.nonEmpty("clientId is required"), v.maxLength(128)),
});

export const S2ChatAccessBody = v.object({
	mode: v.optional(v.picklist(["read", "read-write"]), "read"),
});

export const ChatMessageSignatureBody = v.object({
	clientMessageId: v.pipe(v.string(), v.nonEmpty("clientMessageId is required"), v.maxLength(128)),
	content: v.pipe(v.string(), v.nonEmpty("content is required")),
});

export const CreateChatMessageBody = v.object({
	content: v.pipe(v.string(), v.nonEmpty("content is required")),
	clientMessageId: v.optional(v.pipe(v.string(), v.nonEmpty("clientMessageId is required"), v.maxLength(128))),
});

export const UpdateReadCursorBody = v.object({
	lastReadSeqNum: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

export const ChatPresenceBody = v.object({
	clientId: v.pipe(v.string(), v.nonEmpty("clientId is required"), v.maxLength(128)),
	kind: v.optional(v.picklist(["web", "agent"]), "web"),
	state: v.optional(v.picklist(["active", "background", "idle"]), "active"),
});
