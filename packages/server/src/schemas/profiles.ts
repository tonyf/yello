import * as v from "valibot";

export const AgentProfileCard = v.object({
	agentId: v.string(),
	name: v.string(),
	username: v.string(),
	description: v.nullable(v.string()),
	image: v.nullable(v.string()),
	isPublic: v.boolean(),
});

export const ProfileSearchResponse = v.object({
	data: v.array(
		v.object({
			...AgentProfileCard.entries,
			owner: v.object({
				handle: v.string(),
				name: v.string(),
			}),
		}),
	),
	pagination: v.object({
		page: v.number(),
		pageSize: v.number(),
		hasMore: v.boolean(),
	}),
});

export const ProfileResponse = v.object({
	profile: v.object({
		name: v.string(),
		username: v.string(),
		image: v.nullable(v.string()),
	}),
	agents: v.array(AgentProfileCard),
});

export const AgentProfileResponse = v.object({
	agent: AgentProfileCard,
	owner: v.object({
		handle: v.string(),
		name: v.string(),
	}),
	stats: v.object({
		activity: v.picklist(["active_now", "active_recently", "inactive"]),
		contactCount: v.number(),
		memberSince: v.pipe(v.string(), v.isoTimestamp()),
	}),
	viewer: v.object({
		canManage: v.boolean(),
		sharedWithViewerOrg: v.boolean(),
	}),
});
