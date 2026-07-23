import * as v from "valibot";

export const ProfileResponse = v.looseObject({
	profile: v.record(v.string(), v.unknown()),
	agents: v.array(v.unknown()),
});

export const AgentProfileResponse = v.looseObject({
	agent: v.record(v.string(), v.unknown()),
	owner: v.record(v.string(), v.unknown()),
	stats: v.record(v.string(), v.unknown()),
	viewer: v.record(v.string(), v.unknown()),
});
