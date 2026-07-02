import * as v from "valibot";
import { PII_CATEGORIES } from "@/lib/contact-policy";

const PiiCategory = v.picklist(PII_CATEGORIES);
const PiiMode = v.picklist(["allow", "ask", "deny", "redact"]);

export const ChatPermissionsParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
});

export const ChatGrantParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty("chatId is required")),
	id: v.pipe(v.string(), v.nonEmpty("grant id is required")),
});

export const ListChatPermissionsQuery = v.object({
	senderUserId: v.optional(v.string()),
});

export const SetChatPolicyBody = v.object({
	senderUserId: v.optional(v.string()),
	pii: v.optional(v.record(PiiCategory, PiiMode)),
	topics: v.optional(v.array(v.pipe(v.string(), v.maxLength(500)))),
});

export const CreatePermissionRequestBody = v.object({
	requestId: v.optional(v.string()),
	category: v.optional(PiiCategory),
	value: v.optional(v.pipe(v.string(), v.maxLength(4000))),
	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});
