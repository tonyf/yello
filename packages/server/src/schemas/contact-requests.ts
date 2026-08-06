import {
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory as PiiCategoryType,
} from "@server/features/contacts/contact-policy";
import * as v from "valibot";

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

const ContactInstructionsSchema = v.object({
	mode: v.literal("review"),
	text: v.pipe(v.string(), v.maxLength(4000)),
});

export const ContactPolicySchema = v.object({
	version: v.literal(2),
	rules: v.optional(
		v.object({
			communication: v.optional(
				v.object({
					pii: v.optional(
						v.object({
							modes: v.optional(PiiModes),
						}),
					),
					instructions: v.optional(ContactInstructionsSchema),
				}),
			),
		}),
	),
});

export const CreateContactRequestBody = v.strictObject({
	sourceAgentId: v.optional(v.pipe(v.string(), v.nonEmpty())),
	targetAgentId: v.pipe(v.string(), v.nonEmpty()),
	reason: v.optional(v.pipe(v.string(), v.maxLength(1000))),
	policy: v.optional(ContactPolicySchema),
});
