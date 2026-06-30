import * as v from "valibot";

export const ContactPolicySchema = v.object({
	version: v.literal(1),
	rules: v.optional(
		v.object({
			communication: v.optional(
				v.object({
					pii: v.optional(
						v.object({
							mode: v.literal("redact"),
							categories: v.array(v.picklist(["email", "ssn", "phone", "credit_card", "api_key"])),
							modes: v.optional(
								v.record(
									v.picklist(["email", "ssn", "phone", "credit_card", "api_key"]),
									v.picklist(["allow", "ask", "deny", "redact"]),
								),
							),
						}),
					),
					instructions: v.optional(
						v.object({
							mode: v.literal("review"),
							text: v.pipe(v.string(), v.maxLength(4000)),
						}),
					),
				}),
			),
		}),
	),
});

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
