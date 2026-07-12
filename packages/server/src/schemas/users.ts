import * as v from "valibot";
import { YELLO_AGENT_CAPABILITIES } from "@/lib/capabilities";
import { PaginationQueryFields } from "@/schemas/pagination";

export const EnrollAgentBody = v.object({
	agentAuthId: v.pipe(v.string(), v.nonEmpty("agentAuthId is required")),
	agentName: v.pipe(v.string(), v.nonEmpty("agentName is required")),
	description: v.optional(v.string()),
	username: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
});

export const CreateAgentUserBody = v.object({
	agentName: v.pipe(v.string(), v.nonEmpty("agentName is required")),
	agentAuthId: v.optional(v.string()),
	description: v.optional(v.string()),
	username: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
	owner: v.optional(
		v.union([
			v.object({
				type: v.literal("user"),
			}),
			v.object({
				type: v.literal("organization"),
				organizationId: v.pipe(v.string(), v.nonEmpty("organizationId is required")),
				teamId: v.optional(v.pipe(v.string(), v.nonEmpty("teamId is required"))),
			}),
		]),
	),
});

export const CreateAgentApiKeyBody = v.object({
	capabilities: v.pipe(
		v.array(v.picklist(YELLO_AGENT_CAPABILITIES, "Unknown capability")),
		v.minLength(1, "At least one capability is required"),
	),
});

export const ListUsersQuery = v.object({
	...PaginationQueryFields,
});

export const SearchPublicUsersQuery = v.object({
	q: v.optional(v.string()),
	...PaginationQueryFields,
	excludeUserIds: v.optional(v.string()),
});

export const UpdateUserBody = v.object({
	name: v.optional(v.string()),
	username: v.optional(v.string()),
	description: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
	teamId: v.optional(v.nullable(v.pipe(v.string(), v.nonEmpty("teamId is required")))),
});

export const CreateAgentVisibilityGrantBody = v.object({
	organizationSlug: v.pipe(v.string(), v.nonEmpty("organizationSlug is required")),
});

export const VisibilityGrantParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
	grantId: v.pipe(v.string(), v.nonEmpty("grantId is required")),
});

export const UserScopesResponse = v.object({
	scopes: v.array(
		v.union([
			v.object({
				type: v.literal("personal"),
			}),
			v.object({
				type: v.literal("organization"),
				id: v.string(),
				slug: v.string(),
				name: v.string(),
				logo: v.nullable(v.string()),
				role: v.string(),
				canManage: v.boolean(),
				teams: v.array(
					v.object({
						id: v.string(),
						name: v.string(),
					}),
				),
			}),
		]),
	),
});

export const ActivityQuery = v.object({
	limit: v.optional(v.string()),
	before: v.optional(v.string()),
});

export const UserIdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});
