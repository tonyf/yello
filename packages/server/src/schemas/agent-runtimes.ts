import * as v from "valibot";

export const PendingAgentRuntimeQuery = v.object({
	authAgentId: v.pipe(v.string(), v.nonEmpty("authAgentId is required")),
});

export const AgentRuntimeRegisterBody = v.object({
	name: v.pipe(v.string(), v.nonEmpty("name is required")),
	capabilities: v.optional(v.array(v.string())),
	reason: v.optional(v.string()),
	host_name: v.optional(v.string()),
	login_hint: v.optional(v.string()),
	binding_message: v.optional(v.string()),
});

export const ApproveAgentRuntimeBody = v.object({
	authAgentId: v.pipe(v.string(), v.nonEmpty("authAgentId is required")),
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
	yelloAgentUserId: v.pipe(v.string(), v.nonEmpty("yelloAgentUserId is required")),
	capabilities: v.array(v.string()),
});

export const DenyAgentRuntimeBody = v.object({
	authAgentId: v.pipe(v.string(), v.nonEmpty("authAgentId is required")),
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
	yelloAgentUserId: v.optional(v.string()),
	reason: v.optional(v.string()),
});

export const RuntimeAgentParam = v.object({
	agentUserId: v.pipe(v.string(), v.nonEmpty("agentUserId is required")),
});

export const RuntimeLinkParam = v.object({
	runtimeLinkId: v.pipe(v.string(), v.nonEmpty("runtimeLinkId is required")),
});
