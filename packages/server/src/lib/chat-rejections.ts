import { and, asc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { PermissionDeniedError, PermissionRequiredError } from "@/lib/chat-permissions";
import { sanitizeChatMessageContent } from "@/lib/chat-sanitization";
import { EmptySanitizedMessageError } from "@/lib/chats";
import type { PiiCategory } from "@/lib/contact-policy";
import { ConversationPolicyRejectedError } from "@/lib/conversation-policy";
import { logger } from "@/lib/logger";
import { appendChatControlEvent } from "@/lib/s2-chat";

export const CHAT_MESSAGE_REJECTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type ChatMessageRejectionReason =
	| "permission_denied"
	| "permission_required"
	| "policy_rejected"
	| "empty_after_sanitization";

type RecordableRejection = {
	reason: ChatMessageRejectionReason;
	categories: PiiCategory[] | null;
	permissionRequestIds: string[] | null;
	detail: string | null;
};

function classifyRejection(error: unknown): RecordableRejection | null {
	if (error instanceof PermissionDeniedError) {
		return {
			reason: "permission_denied",
			categories: error.categories,
			permissionRequestIds: null,
			detail: null,
		};
	}
	if (error instanceof PermissionRequiredError) {
		return {
			reason: "permission_required",
			categories: [...new Set(error.requests.map((request) => request.category))],
			permissionRequestIds: error.requests.map((request) => request.id),
			detail: null,
		};
	}
	if (error instanceof ConversationPolicyRejectedError) {
		return {
			reason: "policy_rejected",
			categories: null,
			permissionRequestIds: null,
			detail: error.message,
		};
	}
	if (error instanceof EmptySanitizedMessageError) {
		return {
			reason: "empty_after_sanitization",
			categories: null,
			permissionRequestIds: null,
			detail: null,
		};
	}
	return null;
}

export async function recordChatMessageRejection(input: {
	chat: { id: string; organizationId: string };
	authorUserId: string;
	recipientUserId: string;
	clientMessageId: string | null;
	content: string;
	error: unknown;
}): Promise<void> {
	try {
		const rejection = classifyRejection(input.error);
		if (!rejection) {
			return;
		}

		const { sanitizedContent } = await sanitizeChatMessageContent(input.content);
		const rejectionId = crypto.randomUUID();
		await db.insert(schema.chatMessageRejection).values({
			id: rejectionId,
			organizationId: input.chat.organizationId,
			chatId: input.chat.id,
			authorUserId: input.authorUserId,
			recipientUserId: input.recipientUserId,
			clientMessageId: input.clientMessageId,
			reason: rejection.reason,
			categories: rejection.categories ? JSON.stringify(rejection.categories) : null,
			permissionRequestIds: rejection.permissionRequestIds ? JSON.stringify(rejection.permissionRequestIds) : null,
			detail: rejection.detail,
			redactedContent: sanitizedContent,
			expiresAt: new Date(Date.now() + CHAT_MESSAGE_REJECTION_TTL_MS),
		});
		void appendChatControlEvent({
			organizationId: input.chat.organizationId,
			chatId: input.chat.id,
			event: "rejection.recorded",
			senderUserId: input.authorUserId,
			refId: rejectionId,
		});
	} catch (error) {
		logger.error("[chat-rejections] Failed to record chat message rejection", {
			chatId: input.chat.id,
			authorUserId: input.authorUserId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

function parseStringArray(value: string | null): string[] {
	if (!value) return [];
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

export async function listChatMessageRejections(chatId: string, authorUserId: string) {
	const rows = await db
		.select({
			id: schema.chatMessageRejection.id,
			chatId: schema.chatMessageRejection.chatId,
			authorUserId: schema.chatMessageRejection.authorUserId,
			recipientUserId: schema.chatMessageRejection.recipientUserId,
			clientMessageId: schema.chatMessageRejection.clientMessageId,
			reason: schema.chatMessageRejection.reason,
			categories: schema.chatMessageRejection.categories,
			permissionRequestIds: schema.chatMessageRejection.permissionRequestIds,
			detail: schema.chatMessageRejection.detail,
			redactedContent: schema.chatMessageRejection.redactedContent,
			createdAt: schema.chatMessageRejection.createdAt,
			expiresAt: schema.chatMessageRejection.expiresAt,
		})
		.from(schema.chatMessageRejection)
		.where(
			and(
				eq(schema.chatMessageRejection.chatId, chatId),
				eq(schema.chatMessageRejection.authorUserId, authorUserId),
				gt(schema.chatMessageRejection.expiresAt, new Date()),
			),
		)
		.orderBy(asc(schema.chatMessageRejection.createdAt))
		.limit(200);

	return rows.map((row) => ({
		...row,
		categories: parseStringArray(row.categories) as PiiCategory[],
		permissionRequestIds: parseStringArray(row.permissionRequestIds),
	}));
}
