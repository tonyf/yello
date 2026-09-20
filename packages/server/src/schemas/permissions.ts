import {
	DETERMINISTIC_PII_CATEGORIES,
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory,
} from "@yellobook/privacy/policy";
import { z } from "zod";

const TIER_2_MODE_MESSAGE = "person, address, and date PII categories only support allow or redact modes";

/**
 * Validate that model-only PII categories do not use ask/deny modes.
 */
function hasOnlyAllowedTier2Modes(modes: Partial<Record<PiiCategory, string>>): boolean {
	return PII_CATEGORIES.every((category) => {
		const mode = modes[category];

		return mode === undefined || !isModelOnlyPiiCategory(category) || mode === "allow" || mode === "redact";
	});
}

export const PiiModes = z
	.partialRecord(z.enum(PII_CATEGORIES), z.enum(PII_MODES))
	.refine(hasOnlyAllowedTier2Modes, TIER_2_MODE_MESSAGE);

/**
 * Chat-scoped outbound policy override.
 *
 * Any category omitted here falls through to the connection-level
 * policy and then the system default.
 */
export const ChatPolicySchema = z.strictObject({
	pii: PiiModes.optional(),
	topics: z.array(z.string().max(500)).optional(),
});

export type ChatPolicy = z.infer<typeof ChatPolicySchema>;

/**
 * Permission requests only apply to categories that support the
 * `ask` flow.
 */
const AskCapablePiiCategory = z.enum(DETERMINISTIC_PII_CATEGORIES, {
	error: "person, address, and date PII categories cannot be requested: they only support allow or redact modes",
});

const PermissionRequestStatus = z.enum(["pending", "approved", "denied", "expired"]);

/*
 * Params
 */

export const ChatPolicyParams = z.object({
	chatId: z.uuid(),
	agentId: z.uuid(),
});

export const ChatResourceParams = z.object({
	chatId: z.uuid(),
	id: z.uuid(),
});

/*
 * Chat policy
 */

export const SetChatPolicyBody = ChatPolicySchema;

export const ChatPolicyResponse = z.object({
	chatId: z.uuid(),
	senderAgentId: z.uuid(),
	recipientAgentId: z.uuid(),
	policy: ChatPolicySchema.nullable(),
	modes: PiiModes,
});

/*
 * Permission requests
 */

export const CreatePermissionRequestBody = z.strictObject({
	category: AskCapablePiiCategory,

	value: z.string().min(1, "value is required").max(4000),

	context: z.string().max(2000).optional(),
});

export const UpdatePermissionRequestBody = z.strictObject({
	/*
	 * Omitted context clears the existing value because this is PUT.
	 */
	context: z.string().max(2000).optional(),
});

export const DecidePermissionRequestBody = z.strictObject({
	status: z.enum(["approved", "denied"]),
});

export const PermissionRequestResponse = z.object({
	id: z.uuid(),

	chatId: z.uuid(),
	fromAgentId: z.uuid(),
	toAgentId: z.uuid(),

	category: z.enum(PII_CATEGORIES),
	preview: z.string(),
	context: z.string().nullable(),

	status: PermissionRequestStatus,

	createdAt: z.date(),
	decidedAt: z.date().nullable(),
	expiresAt: z.date().nullable(),
});

export const PermissionRequestListResponse = z.object({
	data: z.array(PermissionRequestResponse),
});

export const PermissionRequestDecisionResponse = z.object({
	...PermissionRequestResponse.shape,

	grantId: z.uuid().nullable(),
});

/*
 * Grants
 */

export const ChatGrantResponse = z.object({
	id: z.uuid(),

	fromAgentId: z.uuid(),
	toAgentId: z.uuid(),

	category: z.enum(PII_CATEGORIES),
	valueHash: z.string(),

	/*
	 * Null when the caller is not currently entitled to decrypt
	 * the grant, including recipient access after revocation.
	 */
	value: z.string().nullable(),

	createdAt: z.date(),
	revokedAt: z.date().nullable(),
});

export const ChatGrantListResponse = z.object({
	data: z.array(ChatGrantResponse),
});
