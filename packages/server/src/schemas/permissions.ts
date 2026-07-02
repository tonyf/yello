import * as v from "valibot";
import {
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory as PiiCategoryType,
} from "@/lib/contact-policy";

const PiiCategory = v.picklist(PII_CATEGORIES);
const PiiMode = v.picklist(PII_MODES);

const TIER_2_MODE_MESSAGE = "person, address, and date PII categories only support allow or redact modes";

function hasOnlyAllowedTier2Modes(modes: Record<string, string>): boolean {
	return Object.entries(modes).every(
		([category, mode]) =>
			!isModelOnlyPiiCategory(category as PiiCategoryType) || mode === "allow" || mode === "redact",
	);
}

const PiiModes = v.pipe(v.record(PiiCategory, PiiMode), v.check(hasOnlyAllowedTier2Modes, TIER_2_MODE_MESSAGE));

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
	pii: v.optional(PiiModes),
	topics: v.optional(v.array(v.pipe(v.string(), v.maxLength(500)))),
});

export const CreatePermissionRequestBody = v.object({
	requestId: v.optional(v.string()),
	category: v.optional(PiiCategory),
	value: v.optional(v.pipe(v.string(), v.maxLength(4000))),
	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});
