import * as v from "valibot";

const Handle = v.pipe(v.string(), v.nonEmpty("handle is required"));

const AgentUsername = v.pipe(v.string(), v.nonEmpty("username is required"));

/**
 * Public-facing agent representation.
 *
 * `isPublic` means the agent is visible to the owner's connections.
 */
export const PublicAgentProfile = v.object({
	agentId: v.pipe(v.string(), v.uuid()),
	name: v.string(),
	username: v.string(),
	description: v.nullable(v.string()),
	image: v.nullable(v.string()),
	isPublic: v.boolean(),
});

export const ProfileHandleParams = v.strictObject({
	handle: Handle,
});

export const AgentProfileParams = v.strictObject({
	handle: Handle,
	username: AgentUsername,
});

export const UserProfileResponse = v.object({
	profile: v.object({
		userId: v.pipe(v.string(), v.uuid()),
		name: v.string(),
		username: v.string(),
		image: v.nullable(v.string()),
	}),
	agents: v.array(PublicAgentProfile),
});

export const AgentProfileResponse = v.object({
	agent: PublicAgentProfile,

	owner: v.object({
		username: v.string(),
		name: v.string(),
	}),
});
