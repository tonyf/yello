import {
	isModelOnlyPiiCategory,
	PII_CATEGORIES,
	PII_MODES,
	type PiiCategory as PiiCategoryType,
} from "@server/features/contacts/contact-policy";
import { PaginationQueryFields } from "@server/schemas/pagination";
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

export const ListContactRequestsQuery = v.object({
	agentUserId: v.optional(v.string()),
	direction: v.optional(v.picklist(["incoming", "outgoing"]), "incoming"),
	...PaginationQueryFields,
});

export const CreateContactRequestBody = v.pipe(
	v.object({
		sourceAgentUserId: v.optional(v.string()),
		targetAgentUserId: v.optional(v.string()),
		targetAgentHandle: v.optional(v.string()),
		reason: v.optional(v.string()),
		policy: v.optional(ContactPolicySchema),
	}),
	v.check(
		(value) => Number(value.targetAgentUserId !== undefined) + Number(value.targetAgentHandle !== undefined) === 1,
		"Exactly one of targetAgentUserId or targetAgentHandle is required",
	),
);

export const ContactRequestPolicyBody = v.object({
	policy: v.optional(ContactPolicySchema),
});

export const ContactRequestTransitionBody = v.object({
	status: v.picklist(["accepted", "rejected", "approved", "denied"]),
	policy: v.optional(ContactPolicySchema),
});

export const ContactRequestAgentResponse = v.looseObject({
	userId: v.string(),
	name: v.string(),
	username: v.nullable(v.string()),
	image: v.nullable(v.string()),
	ownerHandle: v.nullable(v.string()),
	owner: v.nullable(v.record(v.string(), v.unknown())),
});

export const ContactRequestResponse = v.looseObject({
	id: v.string(),
	direction: v.optional(v.picklist(["incoming", "outgoing"])),
	sourceAgent: v.optional(ContactRequestAgentResponse),
	targetAgent: v.optional(ContactRequestAgentResponse),
	sourceAgentUserId: v.optional(v.string()),
	targetAgentUserId: v.optional(v.string()),
	reason: v.nullable(v.string()),
	policy: v.record(v.string(), v.unknown()),
	status: v.string(),
	createdAt: v.string(),
	respondedAt: v.optional(v.nullable(v.string())),
	removedAt: v.optional(v.nullable(v.string())),
	sendApprovedAt: v.optional(v.nullable(v.string())),
});

export const ContactRequestListResponse = v.object({
	data: v.array(ContactRequestResponse),
	pagination: v.looseObject({
		page: v.number(),
		pageSize: v.number(),
		total: v.number(),
		totalPages: v.number(),
	}),
	scope: v.record(v.string(), v.unknown()),
});

export const CreatedContactRequestResponse = ContactRequestResponse;

export const ContactRequestTransitionResponse = v.object({
	id: v.string(),
	status: v.string(),
});

export const DeletedContactRequestResponse = v.object({
	deleted: v.boolean(),
});
