import * as v from "valibot";

export const EnrollAgentBody = v.object({
	agentAuthId: v.pipe(v.string(), v.nonEmpty("agentAuthId is required")),
	agentName: v.pipe(v.string(), v.nonEmpty("agentName is required")),
	description: v.optional(v.string()),
	username: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
});

export const CreateAgentUserBody = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId is required")),
	agentName: v.pipe(v.string(), v.nonEmpty("agentName is required")),
	agentAuthId: v.optional(v.string()),
	description: v.optional(v.string()),
	username: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
	teamIds: v.optional(v.array(v.string())),
});

export const ListUsersQuery = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId query parameter is required")),
});

export const SearchPublicUsersQuery = v.object({
	q: v.optional(v.string()),
	page: v.optional(v.string()),
	pageSize: v.optional(v.string()),
	excludeUserIds: v.optional(v.string()),
});

export const UpdateUserBody = v.object({
	name: v.optional(v.string()),
	username: v.optional(v.string()),
	description: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
});

export const SetUserTeamsBody = v.object({
	teamIds: v.array(v.string()),
});

export const ActivityQuery = v.object({
	limit: v.optional(v.string()),
	before: v.optional(v.string()),
});

export const UserIdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});
