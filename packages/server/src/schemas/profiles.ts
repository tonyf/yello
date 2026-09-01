import { z } from "zod";

const Handle = z.string().min(1, "handle is required");

const AgentUsername = z.string().min(1, "username is required");

/**
 * Public-facing agent representation.
 *
 * `isPublic` means the agent is visible to the owner's connections.
 */
export const PublicAgentProfile = z.object({
	agentId: z.uuid(),
	name: z.string(),
	username: z.string(),
	description: z.string().nullable(),
	image: z.string().nullable(),
	isPublic: z.boolean(),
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
