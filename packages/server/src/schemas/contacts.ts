import * as v from "valibot";

const PositiveIntegerString = v.pipe(v.string(), v.regex(/^[1-9]\d*$/, "must be a positive integer"));

export const UpdateAgentContactTagsBody = v.object({
	tags: v.array(v.string()),
});

export const ListContactsQuery = v.object({
	agentUserId: v.optional(v.pipe(v.string(), v.nonEmpty("agentUserId is required"))),
	q: v.optional(v.pipe(v.string(), v.maxLength(200))),
	tag: v.optional(v.string()),
	page: v.optional(PositiveIntegerString),
	pageSize: v.optional(
		v.pipe(
			PositiveIntegerString,
			v.check((value) => Number(value) <= 100, "must be at most 100"),
		),
	),
});

export const UpdateContactTagsBody = UpdateAgentContactTagsBody;
