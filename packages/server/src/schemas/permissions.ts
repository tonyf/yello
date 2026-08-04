import {
	DETERMINISTIC_PII_CATEGORIES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory as PiiCategoryType,
} from "@server/features/contacts/contact-policy";
import * as v from "valibot";

const PiiCategory = v.picklist(PII_CATEGORIES);
const PiiMode = v.picklist(PII_MODES);

/** Permission requests exist to serve the ask flow, so model-only (tier-2)
 * categories — which cannot be ask/deny — are not requestable (spec §2). */
const AskCapablePiiCategory = v.picklist(
	DETERMINISTIC_PII_CATEGORIES,
	"person, address, and date PII categories cannot be requested: they only support allow or redact modes",
);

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
	senderAgentId: v.optional(v.string()),
});

export const SetChatPolicyBody = v.object({
	senderAgentId: v.optional(v.string()),
	pii: v.optional(PiiModes),
	topics: v.optional(v.array(v.pipe(v.string(), v.maxLength(500)))),
});

export const CreatePermissionRequestBody = v.object({
	requestId: v.optional(v.string()),
	category: v.optional(AskCapablePiiCategory),
	value: v.optional(v.pipe(v.string(), v.maxLength(4000))),
	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});

export const PermissionRequestParams = v.object({
	id: v.pipe(v.string(), v.nonEmpty("permission request id is required")),
});

export const PermissionRequestTransitionBody = v.object({
	status: v.picklist(["approved", "denied"]),
});

export const ChatPermissionsResponse = v.looseObject({
	chatId: v.string(),
	senderAgentId: v.string(),
	recipientAgentId: v.string(),
	modes: v.record(v.string(), v.unknown()),
	policy: v.record(v.string(), v.unknown()),
	grants: v.array(v.unknown()),
	requests: v.array(v.unknown()),
});

export const ChatPermissionRevealsResponse = v.object({
	chatId: v.string(),
	reveals: v.array(v.unknown()),
});

export const ChatPolicyResponse = v.looseObject({
	chatId: v.string(),
	senderAgentId: v.string(),
	policy: v.record(v.string(), v.unknown()),
	modes: v.record(v.string(), v.unknown()),
});

export const PermissionRequestResponse = v.looseObject({
	id: v.string(),
	status: v.string(),
});

export const PermissionDecisionResponse = v.looseObject({
	approved: v.optional(v.boolean()),
	denied: v.optional(v.boolean()),
	grantId: v.optional(v.string()),
});

export const RevokedGrantResponse = v.object({
	id: v.string(),
	revoked: v.boolean(),
});
