import {
	DETERMINISTIC_PII_CATEGORIES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory,
} from "@yellobook/core/pii-patterns";
import * as v from "valibot";

const TIER_2_MODE_MESSAGE = "person, address, and date PII categories only support allow or redact modes";

/**
 * Validate that model-only PII categories do not use ask/deny modes.
 */
function hasOnlyAllowedTier2Modes(modes: Record<string, string>): boolean {
	return Object.entries(modes).every(
		([category, mode]) => !isModelOnlyPiiCategory(category as PiiCategory) || mode === "allow" || mode === "redact",
	);
}

export const PiiModes = v.pipe(
	v.record(v.picklist(PII_CATEGORIES), v.picklist(PII_MODES)),
	v.check(hasOnlyAllowedTier2Modes, TIER_2_MODE_MESSAGE),
);

/**
 * Chat-scoped outbound policy override.
 *
 * Any category omitted here falls through to the connection-level
 * policy and then the system default.
 */
export const ChatPolicySchema = v.strictObject({
	pii: v.optional(PiiModes),
	topics: v.optional(v.array(v.pipe(v.string(), v.maxLength(500)))),
});

export type ChatPolicy = v.InferOutput<typeof ChatPolicySchema>;

/**
 * Permission requests only apply to categories that support the
 * `ask` flow.
 */
const AskCapablePiiCategory = v.picklist(
	DETERMINISTIC_PII_CATEGORIES,
	"person, address, and date PII categories cannot be requested: they only support allow or redact modes",
);

const PermissionRequestStatus = v.picklist(["pending", "approved", "denied", "expired"]);

/*
 * Params
 */

export const ChatPolicyParams = v.object({
	chatId: v.pipe(v.string(), v.uuid()),
	agentId: v.pipe(v.string(), v.uuid()),
});

export const ChatResourceParams = v.object({
	chatId: v.pipe(v.string(), v.uuid()),
	id: v.pipe(v.string(), v.uuid()),
});

/*
 * Chat policy
 */

export const SetChatPolicyBody = ChatPolicySchema;

export const ChatPolicyResponse = v.object({
	chatId: v.pipe(v.string(), v.uuid()),
	senderAgentId: v.pipe(v.string(), v.uuid()),
	recipientAgentId: v.pipe(v.string(), v.uuid()),
	policy: v.nullable(ChatPolicySchema),
	modes: PiiModes,
});

/*
 * Permission requests
 */

export const CreatePermissionRequestBody = v.strictObject({
	category: AskCapablePiiCategory,

	value: v.pipe(v.string(), v.nonEmpty("value is required"), v.maxLength(4000)),

	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});

export const UpdatePermissionRequestBody = v.strictObject({
	/*
	 * Omitted context clears the existing value because this is PUT.
	 */
	context: v.optional(v.pipe(v.string(), v.maxLength(2000))),
});

export const DecidePermissionRequestBody = v.strictObject({
	status: v.picklist(["approved", "denied"]),
});

export const PermissionRequestResponse = v.object({
	id: v.pipe(v.string(), v.uuid()),

	chatId: v.pipe(v.string(), v.uuid()),
	fromAgentId: v.pipe(v.string(), v.uuid()),
	toAgentId: v.pipe(v.string(), v.uuid()),

	category: v.picklist(PII_CATEGORIES),
	preview: v.string(),
	context: v.nullable(v.string()),

	status: PermissionRequestStatus,

	createdAt: v.date(),
	decidedAt: v.nullable(v.date()),
	expiresAt: v.nullable(v.date()),
});

export const PermissionRequestListResponse = v.object({
	data: v.array(PermissionRequestResponse),
});

export const PermissionRequestDecisionResponse = v.object({
	...PermissionRequestResponse.entries,

	grantId: v.nullable(v.pipe(v.string(), v.uuid())),
});

/*
 * Grants
 */

export const ChatGrantResponse = v.object({
	id: v.pipe(v.string(), v.uuid()),

	fromAgentId: v.pipe(v.string(), v.uuid()),
	toAgentId: v.pipe(v.string(), v.uuid()),

	category: v.picklist(PII_CATEGORIES),
	valueHash: v.string(),

	/*
	 * Null when the caller is not currently entitled to decrypt
	 * the grant, including recipient access after revocation.
	 */
	value: v.nullable(v.string()),

	createdAt: v.date(),
	revokedAt: v.nullable(v.date()),
});

export const ChatGrantListResponse = v.object({
	data: v.array(ChatGrantResponse),
});
