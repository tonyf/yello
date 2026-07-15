import * as v from "valibot";
import { PaginationQueryFields } from "@/schemas/pagination";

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

export const ChatPresenceParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
	clientId: v.pipe(v.string(), v.nonEmpty("clientId is required"), v.maxLength(128)),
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

export const ChatPresenceBody = v.object({
	clientId: v.pipe(v.string(), v.nonEmpty("clientId is required"), v.maxLength(128)),
	kind: v.optional(v.picklist(["web", "agent"]), "web"),
	state: v.optional(v.picklist(["active", "background", "idle"]), "active"),
});
