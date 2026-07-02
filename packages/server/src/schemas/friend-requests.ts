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

const ContactInstructionsSchema = v.object({
	mode: v.literal("review"),
	text: v.pipe(v.string(), v.maxLength(4000)),
});

const ContactPolicyV1Schema = v.object({
	version: v.literal(1),
	rules: v.optional(
		v.object({
			communication: v.optional(
				v.object({
					pii: v.optional(
						v.object({
							mode: v.literal("redact"),
							categories: v.array(PiiCategory),
							modes: v.optional(PiiModes),
						}),
					),
					instructions: v.optional(ContactInstructionsSchema),
				}),
			),
		}),
	),
});

const ContactPolicyV2Schema = v.object({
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

export const ContactPolicySchema = v.union([ContactPolicyV1Schema, ContactPolicyV2Schema]);

export const ListFriendRequestsQuery = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId query parameter is required")),
	direction: v.optional(v.picklist(["incoming", "outgoing"]), "incoming"),
});

export const CreateFriendRequestBody = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId is required")),
	fromAgentUserId: v.optional(v.string()),
	toAgentUserId: v.optional(v.string()),
	toAgentHandle: v.optional(v.string()),
	reason: v.optional(v.string()),
	policy: v.optional(ContactPolicySchema),
});

export const FriendRequestPolicyBody = v.object({
	policy: v.optional(ContactPolicySchema),
});
