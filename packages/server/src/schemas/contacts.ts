import * as v from "valibot";

const PositiveIntegerString = v.pipe(v.string(), v.regex(/^[1-9]\d*$/, "must be a positive integer"));

export const ContactAgentParams = v.object({
	contactAgentUserId: v.pipe(v.string(), v.nonEmpty("contactAgentUserId is required")),
});

export const UpdateAgentContactTagsBody = v.object({
	agentUserId: v.optional(v.pipe(v.string(), v.nonEmpty("agentUserId is required"))),
	tags: v.array(v.string()),
});

export const ListAgentContactsQuery = v.object({
	agentUserId: v.optional(v.pipe(v.string(), v.nonEmpty("agentUserId is required"))),
	q: v.optional(v.pipe(v.string(), v.maxLength(200))),
	tag: v.optional(v.string()),
	cursor: v.optional(v.string()),
	limit: v.optional(
		v.pipe(
			PositiveIntegerString,
			v.check((value) => Number(value) <= 100, "must be at most 100"),
		),
	),
});

export const ContactListResponse = v.looseObject({
	data: v.array(v.unknown()),
	page: v.optional(v.number()),
	nextCursor: v.optional(v.nullable(v.string())),
});

export const ContactTagsResponse = v.looseObject({
	contactId: v.string(),
	tags: v.array(v.string()),
});

export const RemoveContactResponse = v.looseObject({
	removed: v.boolean(),
	revokedGrantCount: v.number(),
});
