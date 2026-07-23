import { YELLO_AGENT_CAPABILITIES } from "@server/features/auth/capabilities";
import * as v from "valibot";

export const EnrollAgentBody = v.object({
	agentAuthId: v.pipe(v.string(), v.nonEmpty("agentAuthId is required")),
	agentName: v.pipe(v.string(), v.nonEmpty("agentName is required")),
	description: v.optional(v.string()),
	username: v.optional(v.string()),
	isPublic: v.optional(v.boolean()),
});

export const EnrollAgentResponse = v.object({
	agentUserId: v.string(),
	organizationId: v.string(),
	enrolled: v.boolean(),
});

export const CreateAgentUserBody = v.object({
	agentName: v.pipe(v.string(), v.nonEmpty("agentName is required")),
	agentAuthId: v.optional(v.string()),
	description: v.optional(v.string()),
	internalDescription: v.optional(v.string()),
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

export const UpdateUserBody = v.object({
	name: v.optional(v.string()),
	username: v.optional(v.string()),
	description: v.optional(v.string()),
	internalDescription: v.optional(v.string()),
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

export const UserResponse = v.looseObject({
	id: v.string(),
	name: v.string(),
	email: v.string(),
	role: v.string(),
});

export const UserOwnerResponse = v.looseObject({
	owner: v.record(v.string(), v.unknown()),
	ownerHandle: v.nullable(v.string()),
});

export const UserScopesResponseEnvelope = UserScopesResponse;

export const GeneratedUsernameResponse = v.object({
	username: v.string(),
});

export const CreatedAgentUserResponse = v.looseObject({
	agentUserId: v.string(),
	agentAuthId: v.string(),
	owner: v.record(v.string(), v.unknown()),
	created: v.boolean(),
});

export const UpdatedUserResponse = v.object({
	updated: v.boolean(),
});

export const VisibilityGrantsResponse = v.object({
	grants: v.array(v.unknown()),
});

export const VisibilityGrantResponse = v.object({
	grant: v.unknown(),
});

export const DeletedVisibilityGrantResponse = v.object({
	deleted: v.boolean(),
});

export const UserDetailResponse = v.looseObject({
	userId: v.string(),
	owner: v.record(v.string(), v.unknown()),
	ownerHandle: v.nullable(v.string()),
	name: v.string(),
	agentAuthId: v.nullable(v.string()),
	description: v.nullable(v.string()),
	username: v.nullable(v.string()),
	isPublic: v.nullable(v.boolean()),
	image: v.nullable(v.string()),
	joinedAt: v.string(),
	isAdmin: v.boolean(),
	contactCount: v.number(),
	lastActiveAt: v.nullable(v.string()),
	contacts: v.array(v.unknown()),
});

export const UserCapabilitiesResponse = v.looseObject({
	capabilities: v.array(v.unknown()),
	agentStatus: v.nullable(v.string()),
	agentMode: v.nullable(v.string()),
	lastUsedAt: v.nullable(v.string()),
});

export const DeletedUserResponse = v.object({
	removed: v.boolean(),
	s2Cleanup: v.literal("scheduled"),
});

export const CreatedAgentApiKeyResponse = v.object({
	key: v.nullable(v.string()),
	capabilities: v.array(v.string()),
});
