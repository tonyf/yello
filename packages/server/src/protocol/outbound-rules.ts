import { z } from "zod";
import { OUTBOUND_RULE_UPGRADE_PLAN_IDS } from "./billing";

export const MAX_OUTBOUND_RULES = 20;

export const MAX_RULE_TEXT_BYTES = 16 * 1024;

export const MAX_RULE_MESSAGE_BYTES = 32 * 1024;

export const OutboundRule = z.strictObject({
	id: z.uuid(),
	title: z.string().trim().min(1).max(80),
	instruction: z.string().trim().min(1).max(2000),
	enabled: z.boolean(),
});

export type OutboundRule = z.infer<typeof OutboundRule>;

export const OutboundRules = z
	.array(OutboundRule)
	.max(MAX_OUTBOUND_RULES)
	.superRefine((rules, context) => {
		if (new Set(rules.map((rule) => rule.id)).size !== rules.length)
			context.addIssue({ code: "custom", message: "Rule IDs must be unique." });

		const text = rules.map((rule) => `${rule.title}\n${rule.instruction}`).join("\n");

		if (new TextEncoder().encode(text).length > MAX_RULE_TEXT_BYTES)
			context.addIssue({ code: "custom", message: "Rule text must fit within 16 KiB." });
	});

/** Disabled authoring still permits removing or disabling existing rules. */
export function requiresRuleAuthoring(saved: OutboundRule[], proposed: OutboundRule[]) {
	return requiresRuleEditing(
		saved,
		proposed.filter((rule) => rule.enabled),
	);
}

/** Owners may remove rules or switch them off after paid access ends. */
export function requiresRuleEditing(saved: OutboundRule[], proposed: OutboundRule[]) {
	return proposed.some((rule) => {
		const previous = saved.find((entry) => entry.id === rule.id);

		return (
			!previous ||
			(!previous.enabled && rule.enabled) ||
			previous.title !== rule.title ||
			previous.instruction !== rule.instruction
		);
	});
}

export const OutboundRuleAccess = z.object({
	status: z.enum(["included", "upgrade_required", "billing_unavailable"]),
	organizationId: z.uuid().nullable(),
	requiredPlanIds: z.array(z.enum(OUTBOUND_RULE_UPGRADE_PLAN_IDS)).min(1),
});

export type OutboundRuleAccess = z.infer<typeof OutboundRuleAccess>;

export const OutboundRuleSet = z.object({
	chatId: z.uuid(),
	senderAgentId: z.uuid(),
	recipientAgentId: z.uuid(),
	revision: z.number().int().nonnegative(),
	rules: OutboundRules,
	updatedAt: z.iso.datetime().nullable(),
	authoringAvailable: z.boolean(),
	access: OutboundRuleAccess,
});

export type OutboundRuleSet = z.infer<typeof OutboundRuleSet>;

export const SetOutboundRules = z.strictObject({
	expectedRevision: z.number().int().nonnegative(),
	rules: OutboundRules,
});

export const EvaluateOutboundRules = z
	.strictObject({
		content: z.string().trim().min(1).max(262144),
		draftRules: OutboundRules.optional(),
		expectedRevision: z.number().int().nonnegative().optional(),
	})
	.refine((input) => input.draftRules === undefined || input.expectedRevision !== undefined, {
		message: "Testing a draft requires its expected revision.",
	});

export const RuleProbabilities = z.strictObject({
	complies: z.number().min(0).max(1),
	violates: z.number().min(0).max(1),
	insufficient_context: z.number().min(0).max(1),
});

export const RuleResult = OutboundRule.omit({ enabled: true }).extend({
	outcome: z.enum(["complies", "violates", "uncertain"]),
	reasonCode: z.enum(["rule_violated", "insufficient_context", "low_confidence"]).nullable(),
	confidence: z.number().min(0).max(1),
	probabilities: RuleProbabilities,
});

export type RuleResult = z.infer<typeof RuleResult>;

export const RuleEvaluation = z.object({
	outcome: z.enum(["allowed", "rejected", "uncertain", "sharing_required", "sharing_denied"]),
	policyRevision: z.number().int().nonnegative(),
	saved: z.boolean(),
	results: z.array(RuleResult),
	sharingCategories: z.array(z.string()).optional(),
});

export type RuleEvaluation = z.infer<typeof RuleEvaluation>;

export const OutboundRuleError = z.object({
	error: z.enum([
		"outbound_rule_rejected",
		"outbound_rule_uncertain",
		"outbound_rule_validation_unavailable",
		"outbound_rule_input_too_large",
		"outbound_rule_plan_required",
		"outbound_rule_billing_unavailable",
	]),
	message: z.string(),
	chatId: z.uuid(),
	senderAgentId: z.uuid(),
	operationId: z.uuid(),
	evaluationId: z.uuid(),
	policyRevision: z.number().int().nonnegative(),
	mutation: z.literal("none"),
	retryable: z.boolean(),
	failedRules: z.array(RuleResult),
	nextAction: z.enum(["revise_message_or_contact_owner", "retry_later", "contact_owner"]),
	billingOrganizationId: z.uuid().nullable().optional(),
});

export type OutboundRuleError = z.infer<typeof OutboundRuleError>;

export const RULE_ERROR_STATUS = {
	outbound_rule_rejected: 403,
	outbound_rule_uncertain: 422,
	outbound_rule_validation_unavailable: 503,
	outbound_rule_input_too_large: 413,
	outbound_rule_plan_required: 403,
	outbound_rule_billing_unavailable: 503,
} as const;

export const OutboundRejection = z.object({
	id: z.uuid(),
	operationId: z.uuid(),
	policyRevision: z.number().int().positive(),
	createdAt: z.iso.datetime(),
	outcome: z.enum(["rejected", "uncertain", "unavailable", "too_large", "plan_required"]),
	results: z.array(RuleResult),
});

export const OutboundRejections = z.object({
	data: z.array(OutboundRejection),
	nextCursor: z.string().nullable(),
});
