import {
	DETERMINISTIC_PII_CATEGORIES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory as PiiCategoryType,
} from "@server/features/contacts/contact-policy";
import * as v from "valibot";

export const PiiCategory = v.picklist(PII_CATEGORIES);
export const PiiMode = v.picklist(PII_MODES);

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

export const ChatPolicyParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty()),
	agentId: v.pipe(v.string(), v.nonEmpty()),
});

/** A chat-scoped child resource: a permission request or grant addressed by id. */
export const ChatResourceParams = v.object({
	chatId: v.pipe(v.string(), v.nonEmpty()),
	id: v.pipe(v.string(), v.nonEmpty()),
});

export const SetChatPolicyBody = v.object({
	pii: v.optional(PiiModes),
	topics: v.optional(v.array(v.pipe(v.string(), v.maxLength(500)))),
});

export const CreatePermissionRequestBody = v.object({
	category: AskCapablePiiCategory,
	value: v.pipe(v.string(), v.maxLength(4000)),
	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});

export const UpdatePermissionRequestBody = v.object({
	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});

export const DecidePermissionRequestBody = v.object({
	status: v.picklist(["approved", "denied"]),
});

export const ChatPolicyResponse = v.object({
	chatId: v.string(),
	senderAgentId: v.string(),
	recipientAgentId: v.string(),
	policy: v.nullable(v.record(v.string(), v.unknown())),
	modes: v.record(PiiCategory, PiiMode),
});

export const PermissionRequestResponse = v.object({
	id: v.string(),
	category: v.string(),
	preview: v.string(),
	context: v.nullable(v.string()),
	status: v.picklist(["pending", "approved", "denied", "expired"]),
	createdAt: v.string(),
	decidedAt: v.nullable(v.string()),
	expiresAt: v.nullable(v.string()),
});

export const ChatGrantResponse = v.object({
	id: v.string(),
	fromAgentId: v.string(),
	toAgentId: v.string(),
	category: v.string(),
	valueHash: v.string(),
	value: v.nullable(v.string()),
	createdAt: v.string(),
	revokedAt: v.nullable(v.string()),
});
