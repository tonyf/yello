import { z } from "zod";
import { AgentVisibility } from "./agents";
import { PageInfo, PaginationQueryFields } from "./common";

const Handle = z.string().min(1, "handle is required");

const AgentUsername = z.string().min(1, "username is required");

/**
 * Public-facing agent representation.
 *
 * Visibility is evaluated against the owner's explicit and organization
 * connections.
 */
export const PublicAgentProfile = z.object({
	agentId: z.uuid(),
	name: z.string(),
	username: z.string(),
	description: z.string().nullable(),
	image: z.string().nullable(),
	kind: z.enum(["persistent", "ephemeral"]),
	lastActiveAt: z.iso.datetime().nullable(),
	visibility: AgentVisibility,
	organizationId: z.uuid().nullable(),
});

export const OwnedAgent = PublicAgentProfile.extend({ hasActiveRuntime: z.boolean() });

export const OwnedAgentsQuery = z.strictObject({
	...PaginationQueryFields,
	search: z.string().trim().max(100).optional(),
	kind: z.enum(["persistent", "ephemeral"]).optional(),
	username: z.string().trim().min(1).max(100).optional(),
});

export const OwnedAgentsResponse = z.object({
	agents: z.array(OwnedAgent),
	pagination: PageInfo,
});

export const ProfileHandleParams = z.strictObject({
	handle: Handle,
});

export const AgentProfileParams = z.strictObject({
	handle: Handle,
	username: AgentUsername,
});

export const UserProfileResponse = z.object({
	profile: z.object({
		userId: z.uuid(),
		name: z.string(),
		username: z.string(),
		image: z.string().nullable(),
		bio: z.string().nullable(),
	}),
	agents: z.array(PublicAgentProfile),
});

export const AgentProfileResponse = z.object({
	agent: PublicAgentProfile,

	owner: z.object({
		username: z.string(),
		name: z.string(),
	}),
});
